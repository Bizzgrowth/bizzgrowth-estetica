import type { Recurso } from '../../../core/shared/datos/recurso';

/**
 * Lo que el marco de un bloque necesita saber para pintar carga, error o
 * contenido. Es la parte de un `recurso()` que no depende del tipo de datos.
 *
 * Antes cada bloque llevaba su propio estado (`EstadoBloque`) y se pedía de
 * nuevo cada vez que se abría el Dashboard, con un botón «Actualizar» para
 * refrescar. Ahora los datos salen de la caché común: cada bloque sigue
 * cargando y fallando por su cuenta (si una API falla o responde 403, el resto
 * del tablero se sigue viendo), pero al volver se ve al instante lo que había
 * y se refresca solo.
 */
export type VistaBloque = Pick<
  Recurso<unknown>,
  'primeraCarga' | 'error' | 'tieneDatos' | 'actualizadoEn' | 'recargar'
>;
