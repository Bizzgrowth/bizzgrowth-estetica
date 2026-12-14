import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { ResultadoImportacionPrecios } from '@bizzgrowth-crm/contratos';
import { CABECERA_CSV_PRECIOS, CARACTERES_MAXIMOS_CSV, FILAS_MAXIMAS_CSV } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { PreciosService } from '../../../../core/shared/services/precios.service';
import { ArchivoComponent } from '../../../../core/shared/components/archivo/archivo.component';

/**
 * Importar precios por cantidad o zona desde un CSV (botón «Importar precios»
 * de Servicios). Dos pasos:
 * «Validar» manda el archivo con `simular: true` (el servidor revisa todo,
 * también los solapes con lo que ya hay, y no escribe); «Importar» solo se
 * habilita si ESE MISMO texto pasó la validación sin errores. Con un error no
 * se importa nada.
 */
@Component({
  selector: 'app-importar-precios',
  standalone: true,
  imports: [ArchivoComponent, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './importar-precios.component.html',
  styleUrl: './formulario-precio.component.scss',
})
export class ImportarPreciosComponent {
  private servicio = inject(PreciosService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<ImportarPreciosComponent, number>);

  readonly cabecera = CABECERA_CSV_PRECIOS.join(',');
  /** Solo el formato: códigos y valores evidentemente ficticios (ningún precio inventado). */
  readonly ejemplo = `${CABECERA_CSV_PRECIOS.join(',')}\nCOD1,por_rango,1,10,,unidad,1111,por_unidad,2026-11-01,,\nCOD2,por_zona,,,Zona de muestra,zona,2222,total,2026-11-01,2026-12-31,Nota interna`;
  readonly maximoFilas = FILAS_MAXIMAS_CSV;

  readonly csv = signal('');
  readonly nombreArchivo = signal('');
  readonly resultado = signal<ResultadoImportacionPrecios | null>(null);
  /** El texto exacto que pasó la validación sin errores. */
  readonly validado = signal<string | null>(null);
  readonly ocupado = signal(false);

  readonly puedeImportar = computed(() => this.validado() !== null && this.validado() === this.csv() && !this.ocupado());

  async elegirArchivo(evento: Event): Promise<void> {
    const archivo = (evento.target as HTMLInputElement).files?.[0];
    if (!archivo) return;
    if (archivo.size > CARACTERES_MAXIMOS_CSV * 4) {
      this.notificador.aviso('El archivo es demasiado grande: divídelo en varios.');
      return;
    }
    this.nombreArchivo.set(archivo.name);
    this.cambiar(await archivo.text());
  }

  escribir(evento: Event): void {
    this.cambiar((evento.target as HTMLTextAreaElement).value);
  }

  private cambiar(texto: string): void {
    this.csv.set(texto);
    this.resultado.set(null);
    this.validado.set(null);
  }

  validar(): void {
    const texto = this.csv();
    if (!texto.trim()) return;
    this.ocupado.set(true);
    this.servicio.importar(texto, true).subscribe({
      next: resultado => {
        this.ocupado.set(false);
        this.resultado.set(resultado);
        this.validado.set(resultado.errores.length === 0 && resultado.filas > 0 ? texto : null);
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
      },
    });
  }

  importar(): void {
    if (!this.puedeImportar()) return;
    this.ocupado.set(true);
    this.servicio.importar(this.csv(), false).subscribe({
      next: resultado => {
        this.ocupado.set(false);
        this.referencia.close(resultado.creadas);
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.validado.set(null);
        this.notificador.error(error);
      },
    });
  }

  cancelar(): void {
    this.referencia.close(0);
  }
}
