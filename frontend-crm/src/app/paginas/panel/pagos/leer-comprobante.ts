import { TAMANO_MAXIMO_COMPROBANTE, TAMANO_MINIMO_COMPROBANTE, TIPOS_COMPROBANTE, nombreComprobante } from '@bizzgrowth-crm/contratos';

/** Tipos y tamaño que acepta la API para el comprobante: los mismos del contrato. */
export { TAMANO_MAXIMO_COMPROBANTE, TIPOS_COMPROBANTE };

/** Un comprobante listo para mandar: el contenido va en base64, sin el prefijo «data:…;base64,». */
export interface ComprobanteLeido {
  nombre: string;
  tipo: string;
  contenido: string;
}

/**
 * Revisa el archivo elegido y lo lee a base64, que es como lo espera el backend. Lo usan «Registrar cobro» y
 * «Adjuntar comprobante» de la lista de pagos. Si no sirve, devuelve la clave del texto que lo explica.
 */
export function leerComprobante(archivo: File): Promise<ComprobanteLeido | { error: string }> {
  if (!(TIPOS_COMPROBANTE as readonly string[]).includes(archivo.type)) {
    return Promise.resolve({ error: 'PAGOS.FORM.TIPO_NO_ACEPTADO' });
  }
  if (archivo.size > TAMANO_MAXIMO_COMPROBANTE) return Promise.resolve({ error: 'PAGOS.FORM.ARCHIVO_GRANDE' });
  if (archivo.size < TAMANO_MINIMO_COMPROBANTE) return Promise.resolve({ error: 'PAGOS.FORM.ARCHIVO_VACIO' });
  return new Promise(resolver => {
    const lector = new FileReader();
    lector.onload = () => {
      // readAsDataURL siempre produce una cadena, pero el tipo admite ArrayBuffer: se comprueba en lugar de forzarlo.
      const resultado = lector.result;
      if (typeof resultado !== 'string') {
        resolver({ error: 'PAGOS.FORM.ERROR_COMPROBANTE' });
        return;
      }
      // El nombre va sin carpetas y recortado al largo que guarda la API (conserva la extensión).
      resolver({ nombre: nombreComprobante(archivo.name) || 'comprobante', tipo: archivo.type, contenido: resultado.slice(resultado.indexOf(',') + 1) });
    };
    lector.onerror = () => resolver({ error: 'PAGOS.FORM.ERROR_COMPROBANTE' });
    lector.readAsDataURL(archivo);
  });
}
