import { Injectable, computed, inject, signal } from '@angular/core';
import type { ResumenIa } from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { IaApi } from './ia-api';
import { permisosIa } from './permisos-ia';

export { permisosIa, type PermisosIa } from './permisos-ia';

/**
 * Estado común de la categoría «Inteligencia artificial»: el resumen del
 * borrador (`GET /api/ia`), la revisión vigente y si la sección abierta tiene
 * algo escrito sin guardar. Vive en la ruta de la categoría: todas las
 * secciones y la barra de publicación ven lo mismo.
 *
 * La revisión es UNA para todo el borrador (documento y listas, ): cada
 * guardado devuelve la nueva y se guarda aquí, para que el siguiente guardado,
 * en la misma u otra sección, no choque consigo mismo. Un 409 solo aparece
 * cuando otra persona cambió el borrador entretanto.
 */
@Injectable()
export class IaEstado {
  private api = inject(IaApi);
  private sesion = inject(SesionService);

  readonly permisos = computed(() => permisosIa(p => this.sesion.puede(p), this.sesion.usuario()?.rol ?? null));

  readonly resumen = signal<ResumenIa | null>(null);
  readonly errorResumen = signal<string | null>(null);
  private readonly revisionLocal = signal<number | null>(null);

  /** La revisión con la que se escribe: la última que dijo el servidor. */
  readonly revision = computed(() => this.revisionLocal() ?? this.resumen()?.borrador.revision ?? 0);
  readonly hayCambios = computed(() => this.resumen()?.borrador.hayCambios ?? false);

  /**
   * Sube cuando el borrador cambia entero (descartar, restaurar una versión):
   * cada sección abierta lo vigila y se vuelve a leer sola.
   */
  readonly recarga = signal(0);

  borradorReemplazado(): void {
    this.recarga.update(n => n + 1);
    this.cargar();
  }

  /** Claves de los responsables del borrador, para validar `servicio.responsable` antes de guardar. */
  readonly responsables = signal<string[]>([]);

  /** Nombre de la sección con texto escrito sin guardar (o null). Lo fija cada editor. */
  readonly seccionSinGuardar = signal<string | null>(null);

  /** «Publicar…» del pie de un formulario (junto a «Guardar»); el marco abre el panel de publicar. */
  readonly pedirPublicar = signal(0);

  /** Pide el resumen. Sin `ia:gestionar` no hay nada que pedir (el backend respondería 403). */
  cargar(): void {
    if (!this.permisos().gestionar) return;
    this.api.resumen().subscribe({
      next: resumen => {
        this.resumen.set(resumen);
        this.revisionLocal.set(resumen.borrador.revision);
        this.errorResumen.set(null);
      },
      error: (error: unknown) => this.errorResumen.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar el estado de los cambios. Vuelve a intentarlo en un momento.'),
    });
  }

  /** Tras un guardado: la revisión nueva ya vale, y el resumen se refresca para «hay cambios sin publicar». */
  alGuardar(revision: number): void {
    this.revisionLocal.set(revision);
    this.cargar();
  }

  /** Lo que dijo el servidor al leer una sección o lista: con eso se escribe la próxima vez. */
  fijarRevision(revision: number): void {
    this.revisionLocal.set(revision);
  }

  /** ¿Esta sección o lista tiene cambios frente a lo publicado? */
  cambiada(...claves: string[]): boolean {
    return (this.resumen()?.secciones ?? []).some(s => claves.includes(s.clave) && s.cambiada);
  }
}
