import { Pipe, inject, type PipeTransform } from '@angular/core';
import { SesionService } from '../services/sesion.service';
import { puedeAbrirRuta } from '../utilidades/modulos-panel';

/**
 * `'/panel/servicios' | puedeAbrir`: si la persona abre esa pantalla con sus permisos (`puedeAbrirRuta`). Para
 * enseñar un enlace a otro módulo solo a quien lo tiene; a los demás, el texto sin enlace. No es pura: lee los permisos
 * de la sesión, que pueden llegar después de pintar la página.
 */
@Pipe({ name: 'puedeAbrir', standalone: true, pure: false })
export class PuedeAbrirPipe implements PipeTransform {
  private readonly sesion = inject(SesionService, { optional: true });

  transform(ruta: string): boolean {
    return puedeAbrirSegun(this.sesion, ruta);
  }
}

/** La misma regla para quien no usa la pipe (la cabecera de página). Sin sesión (una prueba aislada), no limita. */
export function puedeAbrirSegun(sesion: Pick<SesionService, 'permisos'> | null | undefined, ruta: string): boolean {
  if (typeof sesion?.permisos !== 'function') return true;
  return puedeAbrirRuta(sesion.permisos(), ruta);
}
