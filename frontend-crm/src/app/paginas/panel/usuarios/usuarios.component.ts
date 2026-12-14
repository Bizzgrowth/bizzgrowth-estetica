import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ESTADOS_USUARIO, esRolAdministrativo, type EstadoUsuario, type UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AvatarComponent } from '../../../core/shared/components/avatar/avatar.component';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import {
  PedirTextoDialogComponent,
  type DatosPedirTexto,
} from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { RestablecerService } from '../../../core/shared/services/restablecer.service';
import { EnlaceRestablecerComponent } from './enlace-restablecer.component';
import { RestablecerMfaComponent, type DatosRestablecerMfa } from './restablecer-mfa.component';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { ETIQUETA_ESTADO_USUARIO, horaNegocio } from '../../../core/shared/utilidades/formato';
import { estadosPresentes, filtrarEquipo, rolesPresentes } from './filtro-equipo';
import { FormularioUsuarioComponent } from './formulario-usuario.component';
import { PermisosUsuarioComponent } from './permisos-usuario.component';
import { PoliticaMfaComponent } from './politica-mfa.component';
import { nombreRolDeCuenta, sesionDeUnNegocio } from './roles-negocio';
import { RolesNegocioUsuarioComponent } from './roles-negocio-usuario.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Las acciones de una fila de Equipo, en el orden de sus columnas. */
type AccionEquipo = 'permisos' | 'nombre' | 'restablecer' | 'mfa' | 'roles' | 'estado' | 'eliminar';

/**
 * Usuarios del CRM.
 *
 * El backend protege la jerarquía (un admin solo gestiona usuarios de cuenta,
 * nadie cambia su propio rol, siempre queda un owner activo); la UI refleja
 * esas mismas reglas para no ofrecer acciones que fallarían.
 *
 * La lista va por la caché común (`recurso()`): al volver se ve al instante y
 * se refresca sola cada 60 s. Crear, editar, cambiar el estado o los roles y
 * eliminar invalida `usuarios`.
 *
 * Rediseño (pantalla «Equipo»): filtros por texto, rol y
 * estado sobre la lista que ya llega (`filtro-equipo.ts`); tabla de anchos
 * fijos que reparte el sobrante entre nombre y correo, y tarjetas en el
 * celular (container query en el SCSS).
 */
@Component({
  selector: 'app-usuarios',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    MatMenuModule,
    MatTooltipModule,
    TranslateModule,
    AvatarComponent,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    PoliticaMfaComponent,
  ],
  templateUrl: './usuarios.component.html',
  styleUrl: './usuarios.component.scss',
})
export class UsuariosComponent {
  private traductor = inject(TranslateService);
  private usuarios = inject(UsuariosService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private restablecer = inject(RestablecerService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  readonly lista = recurso('usuarios:lista', () => this.usuarios.listar());
  readonly items = computed<UsuarioVista[]>(() => this.lista.datos()?.items ?? []);

  /**
   * Gestión del negocio gestiona a su equipo con `usuario:gestionar-cuenta` (solo desde su negocio; la lista
   * ya trae solo a su equipo). La plataforma, con sus permisos de siempre. Las mismas reglas que el servidor
   * (`puedeGestionarUsuarios`, `poder-administrativo.ts`).
   */
  private readonly gestionaSuNegocio = sesionDeUnNegocio(this.sesion) && puedeEscribir(this.sesion, 'usuario:gestionar-cuenta');
  readonly puedeCrear = puedeEscribir(this.sesion, 'usuario:crear') || this.gestionaSuNegocio;
  readonly puedeEditar = puedeEscribir(this.sesion, 'usuario:leer');
  readonly puedeEliminar = puedeEscribir(this.sesion, 'usuario:eliminar') || this.gestionaSuNegocio;
  /**
   * Suspender o retirar exige `usuario:suspender` (plataforma) o, en su negocio, `usuario:gestionar-cuenta`
   * además de editar (`casos-identidad.ts`): sin él el menú solo ofrecería opciones que el servidor rechaza.
   */
  readonly puedeSuspender = puedeEscribir(this.sesion, 'usuario:suspender') || this.gestionaSuNegocio;
  /**
   * «Código de seguridad obligatorio» (qué roles y desde qué día), solo para quien nombra administradores
   * (Dirección). La API exige el mismo permiso en `GET/PUT /mfa/politica`.
   */
  readonly puedePoliticaMfa = puedeEscribir(this.sesion, 'usuario:otorgar-admin');

  // Opciones del menú «Cambiar estado»: todas las del contrato, no solo las
  // que hay en la lista (se puede suspender aunque nadie lo esté).
  readonly estados: { valor: EstadoUsuario; etiqueta: string }[] = ESTADOS_USUARIO.map(valor => ({
    valor,
    etiqueta: ETIQUETA_ESTADO_USUARIO[valor] ?? valor,
  }));

  // ── Filtros ──────────────────────────────────────────────────────────────
  // En el navegador, sobre la lista entera que devuelve la API.
  readonly busqueda = signal('');
  /** Código del rol de la cuenta, o vacío. */
  readonly filtroRol = signal('');
  readonly filtroEstado = signal<EstadoUsuario | ''>('');

  /** Opciones de los selectores: solo lo que hay en la lista. */
  readonly roles = computed(() => rolesPresentes(this.items()));
  readonly estadosEnLista = computed(() => estadosPresentes(this.items()));

  readonly visibles = computed(() =>
    filtrarEquipo(this.items(), {
      busqueda: this.busqueda(),
      rol: this.filtroRol(),
      estado: this.filtroEstado(),
    }),
  );

  readonly hayFiltros = computed(() => Boolean(this.busqueda().trim() || this.filtroRol() || this.filtroEstado()));

  /**
   * Cuántos botones caben como máximo en la columna de acciones con los
   * permisos de esta sesión. La tabla tiene anchos fijos (`table-layout:
   * fixed`): la columna mide justo lo que ocupan sus botones y el resto del
   * ancho se reparte entre nombre y correo.
   */
  /**
   * QA #16: cada acción tiene su columna fija dentro del grupo de botones, así el mismo icono queda en
   * el mismo sitio en todas las filas aunque a una persona le falten acciones (antes, alineados a la derecha, quedaban
   * «en escalera» con 4, 5 o 6 botones por fila). Las columnas dependen solo de los permisos de la sesión.
   */
  readonly columnaAccion: Readonly<Partial<Record<AccionEquipo, number>>> = (() => {
    const columnas: Partial<Record<AccionEquipo, number>> = {};
    let n = 0;
    columnas.permisos = ++n;
    if (this.puedeEditar) {
      // «Cambiar el nombre», «Restablecer contraseña», la verificación y el rol del equipo.
      columnas.nombre = ++n;
      columnas.restablecer = ++n;
      columnas.mfa = ++n;
      columnas.roles = ++n;
    }
    if (this.puedeEditar && this.puedeSuspender) columnas.estado = ++n;
    if (this.puedeEliminar) columnas.eliminar = ++n;
    return columnas;
  })();

  readonly botonesPorFila = Object.keys(this.columnaAccion).length;

  limpiarFiltros(): void {
    this.busqueda.set('');
    this.filtroRol.set('');
    this.filtroEstado.set('');
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Tras cualquier cambio de un usuario: la lista se vuelve a pedir aquí y donde se vea. */
  private invalidar(): void {
    this.almacen.invalidar('usuarios');
  }

  esYo(usuario: UsuarioVista): boolean {
    return this.sesion.usuario()?.id === usuario.id;
  }

  /**
   * ¿Se le ofrecen «Cambiar rol», «Cambiar estado» y «Eliminar»? A uno mismo no (nadie se suspende, se elimina ni se
   * cambia el rol: lo hace otra persona) y, desde el negocio, tampoco a una cuenta de servicio (SISTEMA), que gestiona
   * la plataforma. El servidor aplica las mismas reglas.
   */
  gestionable(usuario: UsuarioVista): boolean {
    if (this.esYo(usuario)) return false;
    return !(this.gestionaSuNegocio && usuario.rolNegocio === 'SISTEMA');
  }

  /** El rol de la cuenta: «Dirección», «Administración» o el del equipo. */
  etiquetaRol(usuario: UsuarioVista): string {
    return nombreRolDeCuenta(usuario);
  }
  etiquetaEstado(estado: string): string {
    return ETIQUETA_ESTADO_USUARIO[estado] ?? estado;
  }

  crear(): void {
    const referencia = this.dialogo.open(FormularioUsuarioComponent, {
      // 44rem: dos columnas de campos y de tarjetas de rol (lo decide el propio
      // formulario con container query); en el celular, el 96 % de la
      // pantalla y una columna.
      width: '44rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  /** Qué módulos ve esta persona. */
  verPermisos(usuario: UsuarioVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    this.dialogo.open(PermisosUsuarioComponent, {
      data: { usuario },
      width: '44rem',
      maxWidth: '96vw',
    });
  }

  /**
   * Cambiar el rol de una persona del equipo (uno solo). Dirección y
   * Administración no trabajan dentro de una cuenta y no llevan rol de equipo.
   */
  editarRoles(usuario: UsuarioVista, evento?: Event): void {
    evento?.stopPropagation();
    const referencia = this.dialogo.open(RolesNegocioUsuarioComponent, {
      data: { usuario },
      // Mismo ancho que «Nuevo usuario»: las tarjetas caben en dos columnas.
      width: '44rem',
      maxWidth: '96vw',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  /** Volver a «Activo» va directo; suspender o retirar le quita la entrada al CRM y pide confirmación. */
  cambiarEstado(usuario: UsuarioVista, estado: EstadoUsuario, evento?: Event): void {
    evento?.stopPropagation();
    if (estado === 'activo') {
      this.guardarEstado(usuario, estado);
      return;
    }
    const etiqueta = ETIQUETA_ESTADO_USUARIO[estado] ?? estado;
    confirmar(this.dialogo, {
      titulo: `Pasar a «${etiqueta}»`,
      mensaje: 'Deja de poder entrar al CRM. Su historial y todo lo que registró se conservan, y se puede volver a poner como activa.',
      detalle: `${usuario.nombreCompleto} · ${usuario.email}`,
      textoConfirmar: `Pasar a «${etiqueta}»`,
      destructivo: true,
    }).subscribe(si => {
      if (si) this.guardarEstado(usuario, estado);
    });
  }

  private guardarEstado(usuario: UsuarioVista, estado: EstadoUsuario): void {
    this.usuarios.actualizar(usuario.id, { estado }).subscribe({
      next: () => {
        this.notificador.exito(this.txt('USUARIOS.ACTUALIZADO'));
        this.invalidar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /**
   * «Restablecer contraseña»: el mismo permiso que la ruta
   * (`POST /restablecer/usuarios/:id`, `usuario:leer` sin ser de solo
   * lectura) y las mismas reglas por persona que `casos-restablecer.ts`: el
   * enlace de Dirección solo lo pide quien nombra a Dirección, y el de
   * Administración o de alguien con un rol administrativo del equipo, quien
   * nombra administradores (los dos permisos son hoy solo de Dirección). A
   * uno mismo no se le ofrece: cambia la suya en «Mi cuenta».
   */
  readonly puedeRestablecer = puedeEscribir(this.sesion, 'usuario:leer');

  puedeRestablecerA(usuario: UsuarioVista): boolean {
    if (!this.puedeRestablecer || this.esYo(usuario) || usuario.estado === 'retirado') return false;
    if (usuario.rol === 'owner') return this.sesion.puede('usuario:otorgar-owner');
    const administrativo = usuario.rol !== 'user' || esRolAdministrativo(usuario.rolNegocio ?? '');
    return !administrativo || this.sesion.puede('usuario:otorgar-admin');
  }

  /**
   * «Restablecer la verificación en dos pasos». Las mismas reglas que
   * «Restablecer contraseña» (la API las aplica con `puedeTomarAccesoDe`), y
   * solo a quien la tiene activa.
   */
  puedeRestablecerMfaA(usuario: UsuarioVista): boolean {
    return this.puedeRestablecerA(usuario) && usuario.segundoFactorActivo === true;
  }

  restablecerMfa(usuario: UsuarioVista, evento?: Event): void {
    evento?.stopPropagation();
    const referencia = this.dialogo.open<RestablecerMfaComponent, DatosRestablecerMfa, boolean | undefined>(RestablecerMfaComponent, {
      data: { usuarioId: usuario.id, persona: usuario.nombreCompleto },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(hecho => {
      if (!hecho) return;
      this.notificador.exito(this.txt('USUARIOS.MFA.LISTO', { persona: usuario.nombreCompleto }));
      this.invalidar();
    });
  }

  /**
   * Corregir el nombre. Va por `PATCH /usuarios/:id`, la misma ruta y
   * el mismo permiso que el estado; el servidor valida de 3 a 200
   * caracteres. El correo no se cambia aquí: es con lo que la persona entra y
   * la regla para cambiarlo está por decidir.
   */
  cambiarNombre(usuario: UsuarioVista, evento?: Event): void {
    evento?.stopPropagation();
    const datos: DatosPedirTexto = {
      titulo: this.txt('USUARIOS.NOMBRE.TITULO'),
      etiqueta: this.txt('COMUN.NOMBRE'),
      ayuda: this.txt('USUARIOS.NOMBRE.AYUDA'),
      valorInicial: usuario.nombreCompleto,
      minimo: 3,
      maximo: 200,
    };
    const referencia = this.dialogo.open<PedirTextoDialogComponent, DatosPedirTexto, string | undefined>(
      PedirTextoDialogComponent,
      { data: datos, width: '28rem', maxWidth: '94vw', autoFocus: 'first-tabbable' },
    );
    referencia.afterClosed().subscribe(nombre => {
      if (!nombre || nombre === usuario.nombreCompleto) return;
      this.usuarios.actualizar(usuario.id, { nombreCompleto: nombre }).subscribe({
        next: () => {
          this.notificador.exito(this.txt('USUARIOS.NOMBRE.LISTO'));
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /**
   * Genera el enlace de un solo uso para que esa persona fije su contraseña.
   *
   * El enlace se muestra una vez y no se vuelve a mostrar: quien lo tenga
   * puede cambiar esa contraseña, así que no se deja guardado en ninguna
   * pantalla ni en el registro de auditoría.
   */
  restablecerContrasena(usuario: UsuarioVista, evento?: Event): void {
    evento?.stopPropagation();
    this.restablecer.generar(usuario.id).subscribe({
      next: resultado => {
        const enlace = `${location.origin}/restablecer?token=${resultado.token}`;
        this.dialogo.open(EnlaceRestablecerComponent, {
          data: { enlace, persona: resultado.usuario, expiraEn: resultado.expiraEn },
          width: '34rem',
          maxWidth: '96vw',
        });
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  eliminar(usuario: UsuarioVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    // Qué se pierde y qué se conserva, en palabras, y la palabra ELIMINAR: no se puede deshacer.
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('USUARIOS.ELIMINAR_TITULO'),
        mensaje:
          'Se borra su cuenta: sus sesiones se cierran y no vuelve a entrar. Lo que hizo en el CRM (clientes, cobros, Auditoría) se conserva.',
        detalle: `${usuario.nombreCompleto} · ${usuario.email}`,
        avisos: [
          'Si atiende como profesional, se borran su horario y las citas de su agenda que ya pasaron. Si tiene citas por venir, no se deja eliminar: muévelas a otro profesional o cancélalas primero.',
          'Si solo quieres que deje de entrar, suspéndela con «Estado»: así se conserva todo y se puede reactivar.',
        ],
        palabra: 'ELIMINAR',
        textoConfirmar: 'Eliminar usuario',
        destructivo: true,
      },
      width: '32rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.usuarios.eliminar(usuario.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('USUARIOS.ELIMINADO'));
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
