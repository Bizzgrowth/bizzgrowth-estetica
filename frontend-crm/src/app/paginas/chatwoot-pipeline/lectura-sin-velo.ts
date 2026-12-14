import { HttpClient, HttpContext, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injector, inject } from '@angular/core';
import { Observable, catchError, throwError } from 'rxjs';
import type { CuerpoError } from '@bizzgrowth-crm/contratos';
import { environment } from '../../../environments/environment';
import { SKIP_SPINNER } from '../../core/interceptors/spinner/spinner-context.token';
import type { ErrorApi, Parametros } from '../../core/shared/services/api.service';

/** Un GET del CRM que no enseña el velo global de carga. */
export type LecturaSinVelo = <T>(ruta: string, parametros?: Parametros) => Observable<T>;

/**
 * GET para el refresco de fondo de las páginas que viven dentro de Chatwoot
 * (`refrescoAutomatico`): pasa por los interceptores (token, cuenta) pero con
 * `SKIP_SPINNER`, porque el velo global taparía la página cada 60 s.
 *
 * `ApiService.get` no deja pasar un `HttpContext`; por eso el error se traduce
 * aquí igual que allí (`ApiService.traducir`): la página distingue 401, 403 y
 * la cuenta por `esErrorApi`. Si `ApiService.get` acepta un contexto, esto se
 * reduce a `api.get(ruta, parametros, contexto)` y la traducción sobra.
 *
 * Se crea en un inicializador de campo (contexto de inyección). `HttpClient`
 * se busca al pedir y no al crear: así un servicio que lo usa se puede montar
 * sin él (sus pruebas solo dan `ApiService`).
 */
export function lecturaSinVelo(): LecturaSinVelo {
  const injector = inject(Injector);
  return <T>(ruta: string, parametros: Parametros = {}): Observable<T> => {
    const http = injector.get(HttpClient);
    let params = new HttpParams();
    for (const [clave, valor] of Object.entries(parametros)) {
      if (valor === undefined || valor === null || valor === '') continue;
      params = params.set(clave, String(valor));
    }
    return http
      .get<T>(`${environment.apiUrl}${ruta}`, { params, context: new HttpContext().set(SKIP_SPINNER, true) })
      .pipe(catchError((error: unknown) => throwError(() => traducir(error))));
  };
}

/** La misma forma que deja `ApiService` (`{codigo, mensaje, detalles, solicitudId, estado}`). */
function traducir(error: unknown): unknown {
  if (!(error instanceof HttpErrorResponse)) return error;
  const cuerpo = error.error as Partial<CuerpoError> | null;
  const traducido: ErrorApi = {
    codigo: cuerpo?.codigo ?? (error.status === 0 ? 'sin_conexion' : 'error_inesperado'),
    mensaje:
      cuerpo?.mensaje ??
      (error.status === 0 ? 'No pudimos conectar con el servidor. Revisa tu conexión.' : 'Ocurrió un error inesperado. Inténtalo de nuevo.'),
    detalles: cuerpo?.detalles ?? [],
    solicitudId: cuerpo?.solicitudId ?? null,
    estado: error.status,
  };
  return traducido;
}
