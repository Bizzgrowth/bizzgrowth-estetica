import { TIPOS_ARCHIVO_CON_LECTURA, type DocumentoVista, type EstadoDocumento } from '@bizzgrowth-crm/contratos';
import type { TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { fechaNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';

/** El color del badge de vigencia de un documento (el texto va siempre al lado: `NOMBRE_ESTADO_DOCUMENTO`). */
export const TONO_ESTADO_DOCUMENTO: Readonly<Record<EstadoDocumento, TonoBadge>> = {
  vigente: 'exito',
  por_vencer: 'aviso',
  vencido: 'error',
  incompleto: 'aviso',
};

/** Un día AAAA-MM-DD como fecha legible del negocio, o «—». */
export function fechaDocumento(dia: string | null): string {
  return dia ? fechaNegocio(`${dia}T12:00:00${desfaseNegocio(dia, '12:00')}`) : '—';
}

/**
 * Qué se dice del texto del archivo bajo el título: si se está leyendo, si no tiene texto legible (escaneado), si no se
 * pudo leer o si su categoría no deja buscar en el contenido. Nada cuando el texto ya se lee entero o no aplica.
 */
export function avisoLecturaTexto(d: DocumentoVista): string | null {
  switch (d.lecturaTexto) {
    case 'pendiente':
    case 'leyendo':
      return 'Leyendo el texto del archivo…';
    case 'sin_texto':
      return 'Sin texto legible (escaneado): solo se busca por sus datos.';
    case 'error':
      return d.lecturaTextoDetalle ?? 'No pudimos leer el texto del archivo.';
    case 'reservado':
      return 'Categoría reservada: su contenido no se busca.';
    case 'leido':
      return d.lecturaTextoDetalle;
    default:
      return d.archivo && TIPOS_ARCHIVO_CON_LECTURA.includes(d.archivo.tipoMime) ? 'Su texto aún no se ha leído.' : null;
  }
}

/** Lo que dice la ficha del documento sobre su texto: lo mismo que la lista y, si ya se leyó entero, que se busca. */
export function lecturaTextoEnFicha(d: DocumentoVista): string | null {
  if (d.lecturaTexto === 'leido' && !d.lecturaTextoDetalle) return 'Leído: la búsqueda y el asistente encuentran su contenido.';
  return avisoLecturaTexto(d);
}
