import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import {
  ExportacionService,
  type ArchivoExportado,
  type EntidadExportable,
  type FiltrosExportacion,
} from '../../../core/shared/services/exportacion.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Qué se puede exportar, con el nombre que entiende el negocio. */
export const OPCIONES_EXPORTACION: readonly { valor: EntidadExportable; etiqueta: string }[] = [
  { valor: 'clientes', etiqueta: 'Clientes' },
  { valor: 'leads', etiqueta: 'Leads' },
  { valor: 'citas', etiqueta: 'Citas' },
];

/**
 * Exportar datos (, «Exportar información»): qué exportar, el rango
 * de fechas y el botón. Sale un CSV y la exportación queda en la auditoría.
 *
 * Es el módulo «Exportar datos» (`/panel/exportar`, `exportar:gestionar`): la
 * ruta y el servidor exigen ese permiso. Por qué no hay más opciones:
 * `analisis-negocio/EXPORTAR-MINIMO.md`.
 */
@Component({
  selector: 'app-exportar-datos',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, MatButtonModule, MatProgressSpinnerModule, CabeceraPaginaComponent, IconoComponent],
  templateUrl: './exportar-datos.component.html',
  styleUrl: './exportar-datos.component.scss',
})
export class ExportarDatosComponent {
  private exportacion = inject(ExportacionService);
  private notificador = inject(NotificadorService);

  readonly opciones = OPCIONES_EXPORTACION;

  readonly entidad = signal<EntidadExportable>('clientes');
  readonly desde = signal('');
  readonly hasta = signal('');

  readonly exportando = signal(false);
  /** Avisos del último archivo (p. ej. que el tope lo cortó). */
  readonly avisos = signal<string[]>([]);

  elegirEntidad(valor: string): void {
    this.entidad.set(valor as EntidadExportable);
    this.avisos.set([]);
  }

  exportar(): void {
    const filtros: FiltrosExportacion = {};
    if (this.desde()) filtros.desde = this.desde();
    if (this.hasta()) filtros.hasta = this.hasta();
    this.exportando.set(true);
    this.avisos.set([]);
    this.exportacion.exportar(this.entidad(), filtros).subscribe({
      next: archivo => {
        this.exportando.set(false);
        this.avisos.set(archivo.avisos);
        this.guardarArchivo(archivo);
      },
      error: (fallo: unknown) => {
        this.exportando.set(false);
        this.notificador.error(fallo, 'No pudimos exportar los datos. Vuelve a intentarlo en un momento.');
      },
    });
  }

  /** Guarda el contenido tal cual, con el BOM que necesita Excel. */
  guardarArchivo(archivo: ArchivoExportado): void {
    const blob = new Blob([archivo.contenido], { type: 'text/csv; charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = archivo.nombre;
    enlace.click();
    URL.revokeObjectURL(url);
  }
}
