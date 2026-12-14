import { HttpClient, HttpContext, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, throwError } from 'rxjs';
import type { CuerpoError, DetalleCampo } from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';
import { SKIP_SPINNER } from '../../interceptors/spinner/spinner-context.token';

/** Error del backend ya normalizado para que la UI no interprete HTTP crudo. */
export interface ErrorApi {
  codigo: string;
  mensaje: string;
  detalles: DetalleCampo[];
  solicitudId: string | null;
  estado: number;
}

export function esErrorApi(valor: unknown): valor is ErrorApi {
  return typeof valor === 'object' && valor !== null && 'codigo' in valor && 'mensaje' in valor;
}

/**
 * La API respondió 404: lo pedido no existe o no está entre lo que esta persona puede ver (el ámbito «propios» responde
 * igual en los dos casos, para no delatar que existe). No es una caída: no se ofrece «Reintentar».
 */
export function esNoEncontrado(fallo: unknown): boolean {
  return esErrorApi(fallo) && fallo.estado === 404;
}

/** Valores aceptados como parámetros de consulta; `undefined` se omite. */
export type Parametros = Record<string, string | number | boolean | undefined | null>;

/**
 * `sinVelo`: la petición no enseña el velo global de carga. Para las pantallas que ya tienen su propia carga por
 * fila o por botón («Cargando…», «Guardando…»): el velo deja toda la app sin clics (`pointer-events: none`) mientras
 * haya una petición lenta en vuelo, y en «Conexiones» una prueba lenta de un proveedor bloqueaba los demás botones.
 */
export interface OpcionesPeticion {
  sinVelo?: boolean;
}

/**
 * Cliente HTTP del CRM. Concentra la URL base y traduce las respuestas de error
 * del backend (`{codigo, mensaje, detalles, solicitudId}`) a un tipo único, de
 * modo que formularios y toasts muestren siempre el mensaje del servidor.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);

  get<T>(ruta: string, parametros?: Parametros, opciones: OpcionesPeticion = {}): Observable<T> {
    return this.http
      .get<T>(this.url(ruta), { params: this.params(parametros), context: this.contexto(opciones) })
      .pipe(catchError(error => this.traducir(error)));
  }

  post<T>(ruta: string, cuerpo?: unknown, opciones: OpcionesPeticion = {}): Observable<T> {
    return this.http
      .post<T>(this.url(ruta), cuerpo ?? {}, { context: this.contexto(opciones) })
      .pipe(catchError(error => this.traducir(error)));
  }

  patch<T>(ruta: string, cuerpo: unknown): Observable<T> {
    return this.http
      .patch<T>(this.url(ruta), cuerpo)
      .pipe(catchError(error => this.traducir(error)));
  }

  /** Sustituye el recurso completo. `patch` edita; esto reemplaza. */
  put<T>(ruta: string, cuerpo: unknown, opciones: OpcionesPeticion = {}): Observable<T> {
    return this.http
      .put<T>(this.url(ruta), cuerpo, { context: this.contexto(opciones) })
      .pipe(catchError(error => this.traducir(error)));
  }

  delete<T>(ruta: string, opciones: OpcionesPeticion = {}): Observable<T> {
    return this.http.delete<T>(this.url(ruta), { context: this.contexto(opciones) }).pipe(catchError(error => this.traducir(error)));
  }

  private contexto(opciones: OpcionesPeticion): HttpContext {
    const contexto = new HttpContext();
    return opciones.sinVelo ? contexto.set(SKIP_SPINNER, true) : contexto;
  }

  private url(ruta: string): string {
    return `${environment.apiUrl}${ruta}`;
  }

  private params(parametros?: Parametros): HttpParams {
    let params = new HttpParams();
    for (const [clave, valor] of Object.entries(parametros ?? {})) {
      if (valor === undefined || valor === null || valor === '') continue;
      params = params.set(clave, String(valor));
    }
    return params;
  }

  private traducir(error: unknown): Observable<never> {
    if (!(error instanceof HttpErrorResponse)) return throwError(() => error);
    const cuerpo = error.error as Partial<CuerpoError> | null;
    const traducido: ErrorApi = {
      codigo: cuerpo?.codigo ?? (error.status === 0 ? 'sin_conexion' : 'error_inesperado'),
      mensaje:
        cuerpo?.mensaje ??
        (error.status === 0
          ? 'No pudimos conectar con el servidor. Revisa tu conexión.'
          : 'Ocurrió un error inesperado. Inténtalo de nuevo.'),
      detalles: cuerpo?.detalles ?? [],
      solicitudId: cuerpo?.solicitudId ?? null,
      estado: error.status,
    };
    return throwError(() => traducido);
  }
}
