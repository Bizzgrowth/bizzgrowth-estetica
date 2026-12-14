import { esErrorApi } from '../../../core/shared/services/api.service';

/**
 * La API no deja pasar a cliente un lead que no está a cargo de quien lo pasa (ámbito «propios»): responde 409 con el
 * campo `asesora`. Un lead sin asesora se puede tomar, así que el diálogo ofrece «Asignármelo y …» en vez de mandar a
 * la persona a buscar cómo asignárselo.
 */
export function faltaAsignarme(error: unknown): boolean {
  return esErrorApi(error) && error.estado === 409 && error.detalles.some(d => d.campo === 'asesora');
}
