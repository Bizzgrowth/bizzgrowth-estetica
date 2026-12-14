import { HttpBackend, HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { Observable, Subject, Subscription, finalize, share, takeUntil } from 'rxjs';
import type {
  ConsultaLeads,
  ConversacionesPersonaVista,
  EstadoSincronizacionVista,
  ListaConSincronizacion,
  ListaLeadsConSincronizacion,
  PaginaLeads,
  ResumenConversacionesVista,
  TableroWhatsappVista,
} from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { ApiService } from '../../../core/shared/services/api.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { urlChatwoot } from '../../../core/shared/utilidades/chatwoot';

/** Cada cuánto mira el panel si Chatwoot trajo algo nuevo (el backend lee Chatwoot cada 15 s). */
export const SONDEO_PANEL_MS = 15_000;

/** Techo de la espera tras errores seguidos: el mismo de la caché (`almacen-datos.service.ts`). */
const MAX_ESPERA_SONDEO_MS = 10 * 60_000;

/**
 * Conversaciones de WhatsApp en el CRM (frente A, demo).
 *
 * Dos caminos:
 *  - lo que pide la persona (abrir una página, una ficha) va por `ApiService`,
 *    con su indicador de carga y la renovación del token;
 *  - el sondeo de fondo va por un cliente sin interceptores: el indicador de
 *    carga del panel tapa la pantalla en cada petición, y un sondeo cada 15 s
 *    la haría parpadear delante del cliente. Lleva las mismas credenciales; si
 *    el token caducó (401), devuelve error y la página sigue con lo que tenía
 *    hasta que la persona haga algo y el token se renueve.
 *
 * Las pantallas leen las conversaciones con `recurso()` y claves
 * `conversaciones:…`; el vigilante de `cambios()` las invalida cuando el
 * backend trae algo nuevo de Chatwoot, así se ven en unos 15 s sin que cada
 * pantalla lo vuelva a pedir todo cada 15 s.
 */
@Injectable({ providedIn: 'root' })
export class WhatsappService {
  private api = inject(ApiService);
  private sesion = inject(SesionService);
  private silencioso = new HttpClient(inject(HttpBackend));
  private atencion = inject(AtencionPagina);
  private almacen = inject(AlmacenDatos);

  /**
   * Un solo vigilante para todas las pantallas que lo usan a la vez (la lista
   * de clientes y la ficha abierta encima no hacen dos sondeos). Se para
   * cuando la última deja de escucharlo.
   */
  private readonly vigilante: Observable<number> = new Observable<number>(suscriptor =>
    this.vigilar(version => suscriptor.next(version)),
  ).pipe(share());

  /** con `totales`, los leads de la cuenta por estado contados en la base (la lista llega con tope). */
  leads(enFondo = false): Observable<ListaLeadsConSincronizacion> {
    return this.pedir('conversaciones/leads', enFondo);
  }

  /**
   * una página de Leads, filtrada y contada en el servidor (`filtrarLeads` de los contratos). Es lo que
   * pide la lista de Leads: 12 tarjetas y sus números, en vez de los 5.000 leads de antes.
   */
  paginaLeads(consulta: ConsultaLeads, enFondo = false): Observable<PaginaLeads> {
    const parametros: Record<string, string | number | undefined> = { pagina: consulta.pagina ?? 1 };
    for (const [clave, valor] of Object.entries(consulta)) {
      if (clave !== 'pagina' && valor !== undefined && valor !== '' && valor !== 'todos') parametros[clave] = valor as string | number;
    }
    return this.pedir('conversaciones/leads', enFondo, parametros);
  }

  resumenesClientes(enFondo = false): Observable<ListaConSincronizacion<{ id: string; conversacion: ResumenConversacionesVista }>> {
    return this.pedir('conversaciones/clientes', enFondo);
  }

  dePersona(tipo: 'lead' | 'cliente', id: string, enFondo = false): Observable<ConversacionesPersonaVista> {
    return this.pedir(`conversaciones/${tipo === 'lead' ? 'leads' : 'clientes'}/${id}`, enFondo);
  }

  tablero(dias: number, bandeja: number | null, enFondo = false): Observable<TableroWhatsappVista> {
    return this.pedir('conversaciones/tablero', enFondo, { dias, bandeja: bandeja ?? undefined });
  }

  estado(): Observable<EstadoSincronizacionVista> {
    return this.pedir('conversaciones/estado', true);
  }

  /**
   * Emite cada vez que el backend trae algo nuevo de Chatwoot (sube `version`),
   * y en ese momento invalida las claves `conversaciones` de la caché. No
   * emite al empezar: la página ya cargó lo suyo. Deja de escuchar al
   * destruirse la pantalla.
   */
  cambios(destruir: DestroyRef): Observable<number> {
    const fin = new Subject<void>();
    destruir.onDestroy(() => {
      fin.next();
      fin.complete();
    });
    return this.vigilante.pipe(takeUntil(fin));
  }

  /**
   * Mira la versión de la sincronización con las reglas del refresco
   * automático: solo con la pestaña visible y sin un diálogo abierto, nunca
   * una consulta encima de otra, espera doble tras cada error (hasta 10 min)
   * y, al volver a la pestaña, mira enseguida. Devuelve cómo pararlo.
   */
  private vigilar(alCambiar: (version: number) => void): () => void {
    let ultima: number | null = null;
    let fallos = 0;
    let temporizador: ReturnType<typeof setTimeout> | null = null;
    let consulta: Subscription | null = null;
    let vivo = true;

    const programar = (): void => {
      if (!vivo) return;
      const espera = fallos === 0 ? SONDEO_PANEL_MS : Math.min(SONDEO_PANEL_MS * 2 ** fallos, MAX_ESPERA_SONDEO_MS);
      temporizador = setTimeout(mirar, espera);
    };

    const mirar = (): void => {
      temporizador = null;
      // Pestaña oculta: no se mira ni se reprograma; al volver se mira (abajo).
      if (!this.atencion.visible()) return;
      if (this.atencion.dialogoAbierto()) {
        programar();
        return;
      }
      const peticion = this.estado()
        .pipe(
          finalize(() => {
            consulta = null;
            programar();
          }),
        )
        .subscribe({
          next: estado => {
            fallos = 0;
            if (ultima !== null && estado.version !== ultima) {
              this.almacen.invalidar('conversaciones');
              alCambiar(estado.version);
            }
            ultima = estado.version;
          },
          error: () => {
            fallos += 1;
          },
        });
      // Si respondió en el acto, `finalize` ya corrió: no queda nada en curso.
      consulta = peticion.closed ? null : peticion;
    };

    const alVolver = this.atencion.alVolver.subscribe(() => {
      // Tras un error se respeta la espera; si no hay nada pendiente, se mira ya.
      if (temporizador === null && consulta === null) mirar();
    });

    mirar();
    return () => {
      vivo = false;
      alVolver.unsubscribe();
      if (temporizador !== null) clearTimeout(temporizador);
      consulta?.unsubscribe();
    };
  }

  /** Enlace a la conversación en Chatwoot, o `null` si no se sabe la URL del panel de Chatwoot. */
  enlace(cuentaChatwoot: string | null, conversacion: number): string | null {
    const base = urlChatwoot();
    if (!base || !cuentaChatwoot) return null;
    return `${base}/app/accounts/${cuentaChatwoot}/conversations/${conversacion}`;
  }

  private pedir<T>(ruta: string, enFondo: boolean, parametros: Record<string, string | number | undefined> = {}): Observable<T> {
    if (!enFondo) return this.api.get<T>(ruta, parametros);
    let params = new HttpParams();
    for (const [clave, valor] of Object.entries(parametros)) {
      if (valor !== undefined && valor !== '') params = params.set(clave, String(valor));
    }
    let headers = new HttpHeaders();
    const token = this.sesion.token();
    const cuenta = this.sesion.cuentaId();
    if (token) headers = headers.set('Authorization', `Bearer ${token}`);
    if (cuenta) headers = headers.set('X-Cuenta-Id', cuenta);
    return this.silencioso.get<T>(`${environment.apiUrl}${ruta}`, { params, headers });
  }
}
