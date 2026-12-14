import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  EntradaCuentaMeta,
  EntradaEditarOficial,
  EstadoMetaConexion,
  EntradaNumeroOficial,
  EstadoConexiones,
  InformeQuitarLinea,
  PruebaEnvioMeta,
  PruebaNumeroOficial,
  ResultadoNumeroOficial,
  ResumenQuitarLinea,
} from '@bizzgrowth-crm/contratos';
import { ApiService, type OpcionesPeticion } from '../../../core/shared/services/api.service';

/**
 * Sin el velo global de carga: cada fila de «Conexiones» ya dice «Cargando…», «Probando…» o «Guardando…»,
 * y el velo dejaba toda la página sin clics mientras un proveedor tardaba en responder.
 */
const SIN_VELO: OpcionesPeticion = { sinVelo: true };

/**
 * `/api/conexiones`: el módulo «Conexiones». Todas las rutas piden `conexiones:administrar`, el mismo permiso
 * de la pantalla; sin él, 403. Ninguna respuesta trae una clave.
 */
@Injectable({ providedIn: 'root' })
export class ConexionesService {
  private api = inject(ApiService);

  /** `fresco`: vuelve a medir las líneas en Chatwoot (si no, vale lo medido en los últimos 30 s). */
  leer(fresco = false): Observable<EstadoConexiones> {
    return this.api.get<EstadoConexiones>('conexiones', fresco ? { fresco: '1' } : undefined, SIN_VELO);
  }

  cambiarIa(bandejaId: number, encendido: boolean): Observable<EstadoConexiones> {
    return this.api.put<EstadoConexiones>(`conexiones/whatsapp/${bandejaId}/ia`, { encendido }, SIN_VELO);
  }

  /** que las conversaciones de una línea por QR u oficial adicional entren al CRM (o dejen de entrar). */
  cambiarCrm(bandejaId: number, incluir: boolean): Observable<EstadoConexiones> {
    return this.api.put<EstadoConexiones>(`conexiones/whatsapp/${bandejaId}/crm`, { incluir }, SIN_VELO);
  }

  /** «Enviar citas a Meta» en una línea (lo cambian Dirección y Administración). Apagar lleva el motivo. */
  cambiarMetaLinea(bandejaId: number, encendido: boolean, motivo: string | null = null): Observable<EstadoConexiones> {
    return this.api.put<EstadoConexiones>(`conexiones/whatsapp/${bandejaId}/meta`, encendido ? { encendido } : { encendido, motivo }, SIN_VELO);
  }

  /** El envío a Meta de todo el negocio (la capa Cuenta; solo Dirección y Administración). Apagar lleva el motivo. */
  cambiarMetaCuenta(encendido: boolean, motivo: string | null = null): Observable<unknown> {
    return this.api.patch<unknown>('ajustes/meta-capi', encendido ? { encendido } : { encendido, motivo });
  }

  /** un aviso de prueba a Meta desde esa línea (contacto de prueba del equipo y código de prueba). */
  probarMetaLinea(bandejaId: number, codigoPrueba: string | null): Observable<PruebaEnvioMeta> {
    return this.api.post<PruebaEnvioMeta>(`conexiones/whatsapp/${bandejaId}/meta/probar`, { codigoPrueba }, SIN_VELO);
  }

  /** «Editar» (nombre) o «Cambiar la clave» de una línea oficial que se agregó después. */
  editarOficial(bandejaId: number, cambio: EntradaEditarOficial): Observable<EstadoConexiones> {
    return this.api.put<EstadoConexiones>(`conexiones/whatsapp-oficial/${bandejaId}`, cambio, SIN_VELO);
  }

  /** lo que se borraría al quitar la línea (no toca nada). */
  resumenQuitar(bandejaId: number): Observable<ResumenQuitarLinea> {
    return this.api.get<ResumenQuitarLinea>(`conexiones/whatsapp/${bandejaId}/quitar`, undefined, SIN_VELO);
  }

  /** quita la línea; `confirmacion` es su nombre tal cual. */
  quitarLinea(bandejaId: number, confirmacion: string): Observable<InformeQuitarLinea> {
    return this.api.post<InformeQuitarLinea>(`conexiones/whatsapp/${bandejaId}/quitar`, { confirmacion }, SIN_VELO);
  }

  probarNumeroOficial(entrada: EntradaNumeroOficial): Observable<PruebaNumeroOficial> {
    return this.api.post<PruebaNumeroOficial>('conexiones/whatsapp-oficial/probar', entrada, SIN_VELO);
  }

  conectarNumeroOficial(entrada: EntradaNumeroOficial): Observable<ResultadoNumeroOficial> {
    return this.api.post<ResultadoNumeroOficial>('conexiones/whatsapp-oficial', entrada, SIN_VELO);
  }

  // ── Meta: la app y las cuentas de Facebook e Instagram (la interfaz, la API) ──

  /** Paso 1: la app de Meta del negocio. Meta la comprueba; el secreto se guarda cifrado y no vuelve. */
  guardarAppMeta(appId: string, appSecret: string): Observable<EstadoMetaConexion> {
    return this.api.put<EstadoMetaConexion>('conexiones/meta/app', { appId, appSecret }, SIN_VELO);
  }

  /** «Probar conexión» de la app guardada (sin datos: la guardada). No guarda nada. */
  probarAppMeta(): Observable<{ appIdFinal: string | null; appNombre: string | null }> {
    return this.api.post<{ appIdFinal: string | null; appNombre: string | null }>('conexiones/meta/app/probar', {}, SIN_VELO);
  }

  /** «Desconectar» la app (Chatwoot la deja de tener en unos minutos). */
  quitarAppMeta(): Observable<EstadoMetaConexion> {
    return this.api.delete<EstadoMetaConexion>('conexiones/meta/app', SIN_VELO);
  }

  /** Paso 2: crea la bandeja en Chatwoot con la clave de la página (o la del usuario). Se pueden varias. */
  conectarCuentaMeta(canal: EntradaCuentaMeta['canal'], tokenPagina: string): Observable<EstadoMetaConexion> {
    return this.api.post<EstadoMetaConexion>('conexiones/meta/cuentas', { canal, tokenPagina }, SIN_VELO);
  }

  /** La quita en Chatwoot y en el CRM. */
  quitarCuentaMeta(id: string): Observable<EstadoMetaConexion> {
    return this.api.delete<EstadoMetaConexion>(`conexiones/meta/cuentas/${encodeURIComponent(id)}`, SIN_VELO);
  }
}
