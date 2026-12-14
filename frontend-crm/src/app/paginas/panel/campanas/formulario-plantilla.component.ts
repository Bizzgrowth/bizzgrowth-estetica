import { Component, computed, inject, signal, type WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { CategoriaPlantilla, PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import {
  CATEGORIAS_PLANTILLA,
  FORMATO_NOMBRE_PLANTILLA,
  IDIOMAS_PLANTILLA,
  NOMBRE_CATEGORIA_PLANTILLA,
  variablesDelCuerpo,
  variablesEnOrden,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Nueva plantilla de WhatsApp: se guarda como **borrador**. La
 * categoría es obligatoria y se elige a la vista, porque «no es lo mismo una
 * categoría marketing que una utilidad» [ENT l.790]. Cada variable {{n}} pide
 * su ejemplo, como lo exige Meta.
 *
 * QA: con una plantilla en `data`, corrige ese borrador (`PATCH`); sin ella, crea uno nuevo.
 */
@Component({
  selector: 'app-formulario-plantilla',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './formulario-plantilla.component.html',
  styleUrl: './segmento-campana.component.scss',
})
export class FormularioPlantillaComponent {
  private servicio = inject(PlantillasWhatsappService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<FormularioPlantillaComponent, PlantillaWhatsappVista | undefined>);
  /** El borrador que se corrige, o `null` al crear uno. */
  readonly existente = inject<PlantillaWhatsappVista | null>(MAT_DIALOG_DATA, { optional: true }) ?? null;

  readonly categorias = CATEGORIAS_PLANTILLA;
  readonly nombreCategoria = NOMBRE_CATEGORIA_PLANTILLA;
  readonly idiomas = IDIOMAS_PLANTILLA;

  readonly nombre = signal(this.existente?.nombre ?? '');
  readonly categoria = signal<CategoriaPlantilla | null>(this.existente?.categoria ?? null);
  readonly idioma = signal<string>(this.existente?.idioma ?? 'es');
  readonly cuerpo = signal(this.existente?.cuerpo ?? '');
  readonly ejemplos = signal<string[]>([...(this.existente?.ejemplos ?? [])]);
  readonly descripcion = signal(this.existente?.descripcion ?? '');
  readonly guardando = signal(false);
  readonly intento = signal(false);

  /** Las variables del cuerpo, en orden ({{1}}, {{2}}…). */
  readonly variables = computed(() => variablesDelCuerpo(this.cuerpo()));
  readonly nombreValido = computed(() => FORMATO_NOMBRE_PLANTILLA.test(this.nombre()) && !this.nombre().startsWith('ejemplo_'));
  readonly variablesValidas = computed(() => {
    const variables = this.variables();
    return !variables.some(n => Number.isNaN(n)) && variablesEnOrden(variables);
  });
  readonly ejemplosCompletos = computed(() => this.variables().every((_, i) => (this.ejemplos()[i] ?? '').trim().length > 0));
  readonly valida = computed(
    () =>
      this.nombreValido() &&
      this.categoria() !== null &&
      this.cuerpo().trim().length > 0 &&
      this.variablesValidas() &&
      this.ejemplosCompletos(),
  );

  texto(senal: WritableSignal<string>, evento: Event | string): void {
    senal.set((typeof evento === 'string' ? evento : (evento.target as HTMLInputElement).value));
  }

  elegirCategoria(categoria: CategoriaPlantilla): void {
    this.categoria.set(categoria);
  }

  ejemplo(indice: number, evento: Event): void {
    const lista = [...this.ejemplos()];
    lista[indice] = (evento.target as HTMLInputElement).value;
    this.ejemplos.set(lista);
  }

  guardar(): void {
    this.intento.set(true);
    const categoria = this.categoria();
    if (!this.valida() || !categoria) return;
    this.guardando.set(true);
    const entrada = {
      nombre: this.nombre(),
      categoria,
      idioma: this.idioma(),
      cuerpo: this.cuerpo().trim(),
      ejemplos: this.variables().map((_, i) => (this.ejemplos()[i] ?? '').trim()),
      descripcion: this.descripcion().trim() || null,
    };
    (this.existente ? this.servicio.editar(this.existente.id, entrada) : this.servicio.crear(entrada))
      .subscribe({
        next: plantilla => {
          this.guardando.set(false);
          this.referencia.close(plantilla);
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          this.notificador.error(error);
        },
      });
  }

  cancelar(): void {
    this.referencia.close(undefined);
  }
}
