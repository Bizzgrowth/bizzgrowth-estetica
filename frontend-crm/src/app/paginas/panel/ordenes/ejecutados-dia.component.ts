import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { TranslateModule } from '@ngx-translate/core';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService } from '../../../core/shared/services/ordenes.service';
import { hoyNegocio, horaNegocio, pesos, sumarDias } from '../../../core/shared/utilidades/formato';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Ítems ejecutados de un día, por orden, responsable y valor aplicado.
 *
 * Sustituye el paso de la historia en papel por gerencia: gerencia
 * descarga el día y lo cruza con el cuadro de ingresos, que sigue fuera del
 * CRM. Es parte de Órdenes.
 *
 * El día va en la clave de la caché común (`recurso()`): volver a un día ya
 * visto es instantáneo, y el de hoy se refresca solo cada 60 s.
 */
@Component({
  selector: 'app-ejecutados-dia',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    MatButtonModule,
    TranslateModule,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './ejecutados-dia.component.html',
  styleUrl: './ejecutados-dia.component.scss',
})
export class EjecutadosDiaComponent {
  private ordenes = inject(OrdenesService);
  private notificador = inject(NotificadorService);

  readonly dia = signal(hoyNegocio());
  /** Marcar un ítem en «Órdenes» invalida `ordenes`: este listado también se vuelve a pedir. */
  readonly lectura = recurso(
    () => `ordenes:ejecutados:${this.dia()}`,
    () => this.ordenes.ejecutados(this.dia()),
  );
  readonly listado = this.lectura.datos;
  readonly exportando = signal(false);
  /** «;» es el que suele esperar Excel en español; «,» el estándar [VERIFICAR]. */
  separador: ',' | ';' = ',';

  cambiarDia(valor: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) return;
    // Cambia la clave: ese día sale de la caché o se pide.
    this.dia.set(valor);
  }

  /** Hora del listado a la vista, para el aviso de refresco fallido. */
  horaListado(): string {
    const fecha = this.lectura.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  moverDia(dias: number): void {
    this.cambiarDia(sumarDias(this.dia(), dias));
  }

  esHoy(): boolean {
    return this.dia() === hoyNegocio();
  }

  /** CSV generado y auditado por el servidor; aquí solo se descarga. */
  exportar(): void {
    this.exportando.set(true);
    this.ordenes.exportarEjecutados(this.dia(), this.separador).subscribe({
      next: archivo => {
        this.exportando.set(false);
        this.descargar(archivo.nombre, archivo.csv);
      },
      error: (error: unknown) => {
        this.exportando.set(false);
        this.notificador.error(error);
      },
    });
  }

  monto(valor: number | null): string {
    return valor === null ? '—' : pesos(valor);
  }

  hora(iso: string): string {
    return horaNegocio(iso);
  }

  /** El CSV ya trae el BOM que necesita Excel: se descarga tal cual. */
  protected descargar(nombre: string, csv: string): void {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombre;
    enlace.click();
    URL.revokeObjectURL(url);
  }
}
