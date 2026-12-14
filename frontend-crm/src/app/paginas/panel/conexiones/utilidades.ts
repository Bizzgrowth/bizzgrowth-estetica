import type { MatDialog } from '@angular/material/dialog';
import { map, type Observable } from 'rxjs';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { esErrorApi, esNoEncontrado } from '../../../core/shared/services/api.service';

/** Abre la confirmación común del panel y avisa solo si se confirmó. */
export function confirmar(dialogo: MatDialog, datos: DatosConfirmar): Observable<boolean> {
  return dialogo
    .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
    .afterClosed()
    .pipe(map((r: unknown) => r === true));
}

/**
 * Lo común de las filas de «Conexiones»: un solo lugar para leer los errores de la API y para validar el
 * código del segundo factor. Lo usan WhatsApp, Meta, la voz y la copia externa.
 */

/** El mensaje de un error de la API, o el de respaldo. */
export function mensajeDe(error: unknown, respaldo: string): string {
  return typeof error === 'object' && error !== null && 'mensaje' in error && typeof (error as { mensaje: unknown }).mensaje === 'string'
    ? (error as { mensaje: string }).mensaje
    : respaldo;
}

/** Los errores de la API, por campo del formulario (`token` es la clave). Sin detalles, el mensaje va a `general`. */
export function erroresDeApi(fallo: unknown): Record<string, string> {
  if (!esErrorApi(fallo)) return { general: 'No pudimos completar la acción. Vuelve a intentarlo en un momento.' };
  const salida: Record<string, string> = {};
  for (const d of fallo.detalles ?? []) salida[d.campo === 'token' ? 'clave' : d.campo] ??= d.mensaje;
  if (Object.keys(salida).length === 0) salida['general'] = fallo.mensaje;
  return salida;
}

/** Si la API respondió que la ruta no existe (404): la conexión aún no está en este servidor. */
export { esNoEncontrado };

/** Los 6 dígitos de la aplicación de códigos. */
export const codigoValido = (codigo: string): boolean => /^\d{6}$/.test(codigo.trim());

/** «1,2 MB», «830 KB»: el tamaño de una copia. */
export function tamanoLegible(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB'];
  let valor = bytes;
  let i = 0;
  while (valor >= 1024 && i < unidades.length - 1) {
    valor /= 1024;
    i++;
  }
  return `${valor.toLocaleString('es-CO', { maximumFractionDigits: i === 0 ? 0 : 1 })} ${unidades[i]}`;
}
