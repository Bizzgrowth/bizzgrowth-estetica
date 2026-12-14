import type { PestanaModulo } from '../../../core/shared/components/pestanas-modulo/pestanas-modulo.component';
import type { SesionService } from '../../../core/shared/services/sesion.service';

/**
 * Las pestañas del módulo «Documentos»: los documentos con sus vencimientos y, para quien puede configurarlo
 * (`documento:administrar`, el permiso de su ruta y de su API), «Configuración».
 */
export function pestanasDocumentos(puede: (permiso: Parameters<SesionService['puede']>[0]) => boolean): PestanaModulo[] {
  return [
    { ruta: '/panel/documentos', texto: 'Documentos', clave: 'documentos' },
    ...(puede('documento:administrar') ? [{ ruta: '/panel/documentos/configuracion', texto: 'Configuración', clave: 'configuracion' }] : []),
  ];
}
