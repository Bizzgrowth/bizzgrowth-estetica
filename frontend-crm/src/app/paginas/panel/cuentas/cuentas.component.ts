import { Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { CuentaVista } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import type { DatosNegocio } from '../../../core/shared/services/cuentas.service';
import { EditarNegocioComponent } from './editar-negocio.component';
import { CuentasService } from '../../../core/shared/services/cuentas.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';

/**
 * Cuentas: administración interna.
 *
 * La operación real es una sola negocio, pero el backend es multi-cuenta y aquí se
 * elige sobre cuál se trabaja (lo que viaja en `X-Cuenta-Id`). Una cuenta
 * archivada solo admite lectura. En una instalación de una sola institución,
 * crear, archivar y eliminar no llegan en los permisos de la sesión: la página
 * queda en los datos de esa institución.
 *
 * La lista va por el mecanismo común (`core/shared/datos/recurso.ts`). Como
 * la caché va por cuenta, al elegir otra cuenta la lista se vuelve a pedir.
 */
@Component({
  selector: 'app-cuentas',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './cuentas.component.html',
  styleUrl: './cuentas.component.scss',
})
export class CuentasComponent {
  private traductor = inject(TranslateService);
  private cuentas = inject(CuentasService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  private readonly lista = recurso('cuentas:lista', () => this.cuentas.listar());
  readonly items = computed<CuentaVista[]>(() => this.lista.datos()?.items ?? []);
  readonly cargando = computed(() => this.lista.primeraCarga());
  readonly fallo = computed(() => this.lista.error() !== null && !this.lista.tieneDatos());

  readonly puedeCrear = puedeEscribir(this.sesion, 'cuenta:crear');
  readonly puedeEditar = puedeEscribir(this.sesion, 'cuenta:editar');
  readonly puedeArchivar = puedeEscribir(this.sesion, 'cuenta:archivar');
  readonly puedeEliminar = puedeEscribir(this.sesion, 'cuenta:eliminar');

  /**
   * Cuántos botones de icono caben como máximo en la columna de acciones con
   * los permisos de esta sesión (editar, archivar, eliminar). La tabla tiene
   * anchos fijos (`table-layout: fixed`): la columna mide esos botones más el
   * hueco de la acción con texto («Trabajar aquí» o «Reactivar»), y el resto
   * del ancho es para el nombre. Mismo criterio que la tabla de Equipo.
   */
  readonly botonesPorFila =
    (this.puedeEditar ? 1 : 0) + (this.puedeArchivar ? 1 : 0) + (this.puedeEliminar ? 1 : 0);

  /** «Reintentar» del estado de error. */
  cargar(): void {
    this.lista.recargar();
  }

  /** Tras crear, editar, archivar, reactivar o eliminar una cuenta. */
  private refrescar(): void {
    this.almacen.invalidar('cuentas');
  }

  esActiva(cuenta: CuentaVista): boolean {
    return this.sesion.cuentaId() === cuenta.id;
  }

  /** Cambia la cuenta sobre la que opera la sesión. */
  usar(cuenta: CuentaVista, evento?: Event): void {
    evento?.stopPropagation();
    this.sesion.fijarCuenta(cuenta);
    this.notificador.exito(this.txt('CUENTAS.TRABAJANDO_EN', { nombre: cuenta.nombre }));
  }

  /**
   * «Ciudad» o «Ciudad, Región»; cadena vacía si no hay dato.
   *
   * No se repite el departamento cuando coincide con la ciudad, que es el caso
   * del negocio: «Ciudad, Ciudad» se lee como un error.
   */
  ubicacion(cuenta: CuentaVista): string {
    const ciudad = cuenta.ciudad?.trim() ?? '';
    const departamento = cuenta.departamento?.trim() ?? '';
    if (!ciudad) return departamento;
    if (!departamento || departamento === ciudad) return ciudad;
    return ciudad + ', ' + departamento;
  }

  crear(): void {
    this.abrirFormulario(null);
  }

  /**
   * Alta y edición comparten formulario.
   *
   * Antes el alta pedía solo el nombre con un diálogo genérico de texto, y una
   * negocio en la lista no decía dónde queda ni a quién llamar. Ahora se piden
   * los datos que la identifican; solo el nombre es obligatorio.
   */
  private abrirFormulario(negocio: CuentaVista | null): void {
    const referencia = this.dialogo.open(EditarNegocioComponent, {
      data: { negocio },
      width: '42rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe((datos?: DatosNegocio) => {
      if (!datos) return;
      const peticion = negocio
        ? this.cuentas.actualizar(negocio.id, datos)
        : this.cuentas.crear(datos);
      peticion.subscribe({
        next: actualizada => {
          this.notificador.exito(this.txt(negocio ? 'CUENTAS.ACTUALIZADA' : 'CUENTAS.CREADA'));
          // Si se editó el negocio en la que se está trabajando, la cabecera
          // tiene que reflejar el nombre nuevo sin recargar la página.
          if (negocio && this.esActiva(negocio)) this.sesion.fijarCuenta(actualizada);
          this.refrescar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  renombrar(cuenta: CuentaVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción de la fila
    // entera.
    evento?.stopPropagation();
    this.abrirFormulario(cuenta);
  }


  archivar(cuenta: CuentaVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('CUENTAS.ARCHIVAR_TITULO'),
        mensaje: this.txt('CUENTAS.ARCHIVAR_MENSAJE'),
        detalle: cuenta.nombre,
        textoConfirmar: this.txt('CUENTAS.ARCHIVAR'),
        destructivo: true,
      },
      width: '28rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.cuentas.archivar(cuenta.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('CUENTAS.ARCHIVADA_OK'));
          this.refrescar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  reactivar(cuenta: CuentaVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    this.cuentas.reactivar(cuenta.id).subscribe({
      next: () => {
        this.notificador.exito(this.txt('CUENTAS.REACTIVADA_OK'));
        this.refrescar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  eliminar(cuenta: CuentaVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('CUENTAS.ELIMINAR_TITULO'),
        mensaje: this.txt('CUENTAS.ELIMINAR_MENSAJE'),
        detalle: cuenta.nombre,
        textoConfirmar: this.txt('APP.ELIMINAR'),
        destructivo: true,
      },
      width: '28rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.cuentas.eliminar(cuenta.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('CUENTAS.ELIMINADA'));
          if (this.esActiva(cuenta)) this.sesion.fijarCuenta(null);
          this.refrescar();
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
