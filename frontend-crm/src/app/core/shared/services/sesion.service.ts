import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, catchError, defer, finalize, map, of, retry, shareReplay, tap, throwError, timeout, timer } from 'rxjs';
import type {
  CodigoPermiso,
  CuentaVista,
  SesionEmitida,
  UsuarioVista,
} from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';

const CLAVE_ACCESO = 'crm.accessToken';
const CLAVE_REFRESCO = 'crm.refreshToken';
const CLAVE_CUENTA = 'crm.cuentaId';
/**
 * Última negocio con la que trabajó un owner/admin en este navegador. A
 * diferencia de `CLAVE_CUENTA` sobrevive a cerrar la sesión: al volver a
 * entrar se usa si sigue activa. Nunca viaja en una petición.
 */
const CLAVE_ULTIMA_CUENTA = 'crm.ultimaCuentaId';
/**
 * «Recordar este equipo» (30 días sin código al entrar). Los tokens que
 * dio el CRM en este navegador, uno por persona que lo pidió (como mucho
 * {@link EQUIPOS_MAXIMOS}). Sobreviven a cerrar la sesión, que es su razón de
 * ser. Solo viajan al entrar (`POST /api/sesion`); el CRM guarda su hash y
 * comprueba que el token sea de quien entra. No sirven para el corte del
 * agente ni para nada más: ahí se pide el código.
 */
const CLAVE_EQUIPOS = 'crm.equiposRecordados';
const EQUIPOS_MAXIMOS = 10;

/** Tiempo máximo de cada intento de renovación antes de darlo por perdido y reintentar. */
export const LIMITE_RENOVACION_MS = 10_000;

/** Esperas entre intentos de renovación cuando el servidor no responde: tres reintentos más, a 1, 2 y 4 s. */
export const ESPERAS_RENOVACION_MS: readonly number[] = [1_000, 2_000, 4_000];

/**
 * La API rechazó la renovación de forma explícita y la sesión del navegador ya se limpió: hay que volver a entrar.
 * Cualquier otro fallo al renovar (sin red, servidor reiniciándose) no es esto.
 */
export class SesionPerdida extends Error {
  constructor() {
    super('La sesión ya no es válida.');
    this.name = 'SesionPerdida';
  }
}

/**
 * ¿La API rechazó la renovación? Solo cuenta su respuesta propia (`{ codigo, mensaje }`): 401 o 403 (sesión cerrada,
 * revocada o vencida) o 400 (lo enviado no vale). Un 401, 502, 503 o 504 del proxy sin ese cuerpo, la red caída o el
 * tiempo agotado son fallos pasajeros: la sesión sigue.
 */
export function esRechazoDeSesion(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse)) return false;
  if (error.status !== 400 && error.status !== 401 && error.status !== 403) return false;
  const cuerpo: unknown = error.error;
  return typeof cuerpo === 'object' && cuerpo !== null && typeof (cuerpo as { codigo?: unknown }).codigo === 'string';
}

/**
 * Respuesta del login cuando el usuario tiene segundo factor: todavía no hay
 * sesión, solo un ticket de un solo uso que se canjea con el código.
 */
export interface DesafioMfa {
  mfaRequerido: true;
  ticket: string;
  expiraEn: number;
}

/** Distingue el desafío de una sesión ya emitida. */
export function esDesafioMfa(valor: SesionEmitida | DesafioMfa): valor is DesafioMfa {
  return 'mfaRequerido' in valor;
}

/**
 * la sesión del segundo paso, con el token de «Recordar este equipo» (si
 * se marcó) y, si se entró con un código de recuperación, cuántos quedan.
 */
export type SesionSegundoPaso = SesionEmitida & {
  equipoRecordado?: { token: string; expiraEn: string };
  codigosRecuperacionRestantes?: number;
};

/**
 * Sesión contra el backend propio del CRM (`POST /api/sesion`). No hay proveedor
 * de identidad externo: el backend emite un token de acceso corto (15 min) y un
 * refresh rotatorio de 7 días que este servicio guarda en el navegador y renueva ({@link SesionService.renovar}).
 *
 * La cuenta activa se guarda aparte porque el backend la exige en el header
 * `X-Cuenta-Id` para owner/admin: su token no trae cuenta (`cuentaId: null`) y
 * son ellos quienes eligen sobre cuál operan. Un `user` siempre lleva la suya.
 */
@Injectable({ providedIn: 'root' })
export class SesionService {
  private http = inject(HttpClient);

  /** La renovación en curso en esta pestaña: quien la pida mientras tanto espera esa misma. */
  private renovacion: Observable<string> | null = null;

  readonly usuario = signal<UsuarioVista | null>(null);
  readonly cuentaActiva = signal<CuentaVista | null>(null);
  readonly autenticado = computed(() => this.usuario() !== null);

  /** Permisos efectivos del rol, tal como los calcula el backend. */
  readonly permisos = computed<readonly CodigoPermiso[]>(() => this.usuario()?.permisos ?? []);

  /**
   * Acaba de iniciar sesión en esta pestaña.
   *
   * Solo sirve para que el panel enseñe la bienvenida una vez. No se guarda en
   * `localStorage` a propósito: recargar el panel no es entrar, y ver la
   * animación en cada F5 cansaría al tercer día.
   */
  readonly recienEntrado = signal(false);

  /** Lo llama el login justo antes de navegar al panel. */
  marcarEntrada(): void {
    this.recienEntrado.set(true);
  }

  /** Lo llama el panel cuando la bienvenida termina. */
  bienvenidaVista(): void {
    this.recienEntrado.set(false);
  }

  /**
   * Está cerrando sesión.
   *
   * El panel enseña la despedida y navega a `/entrar` cuando termina. La
   * revocación en el backend ya salió: esto solo decide qué se ve mientras.
   */
  readonly saliendo = signal(false);

  marcarSalida(): void {
    this.recienEntrado.set(false);
    this.saliendo.set(true);
  }

  /** Lo llama el panel cuando la despedida termina y ya navegó. */
  salidaVista(): void {
    this.saliendo.set(false);
  }

  token(): string | null {
    return localStorage.getItem(CLAVE_ACCESO);
  }

  refresco(): string | null {
    return localStorage.getItem(CLAVE_REFRESCO);
  }

  /** Cuenta que viaja en `X-Cuenta-Id`. Puede no existir aún para owner/admin. */
  cuentaId(): string | null {
    return localStorage.getItem(CLAVE_CUENTA);
  }

  /** La última negocio usada en este navegador (ver `CLAVE_ULTIMA_CUENTA`). */
  ultimaCuentaId(): string | null {
    return localStorage.getItem(CLAVE_ULTIMA_CUENTA);
  }

  /** ¿El rol actual tiene este permiso? Se usa para ocultar acciones en la UI. */
  puede(permiso: CodigoPermiso): boolean {
    return this.permisos().includes(permiso);
  }

  /**
   * Su rol solo consulta (AUDITORÍA «R»). Lo dice el
   * servidor en la sesión; la guardia le niega todo lo que escribe.
   */
  readonly soloLectura = computed(() => this.usuario()?.soloLectura === true);


  /**
   * Primer paso del login. Con segundo factor activo devuelve un desafío en
   * lugar de una sesión: la contraseña por sí sola no deja nada utilizable.
   */
  entrar(email: string, contrasena: string): Observable<SesionEmitida | DesafioMfa> {
    const equipos = this.equiposRecordados();
    return this.http
      .post<SesionEmitida | DesafioMfa>(`${environment.apiUrl}sesion`, {
        email,
        contrasena,
        ...(equipos.length > 0 ? { equipos } : {}),
      })
      .pipe(tap(respuesta => {
        if (!esDesafioMfa(respuesta)) this.guardar(respuesta);
      }));
  }

  /**
   * Segundo paso: canjea el ticket y el código por la sesión real. Con
   * `recordarEquipo`, guarda el token que devuelve el CRM.
   */
  verificarMfa(ticket: string, codigo: string, recordarEquipo = false): Observable<SesionSegundoPaso> {
    return this.http
      .post<SesionSegundoPaso>(`${environment.apiUrl}sesion/mfa`, { ticket, codigo, ...(recordarEquipo ? { recordarEquipo: true } : {}) })
      .pipe(
        tap(sesion => {
          this.guardar(sesion);
          if (sesion.equipoRecordado) this.recordarEquipo(sesion.equipoRecordado.token);
        }),
      );
  }

  /** los tokens de equipo recordado de este navegador (lo que no se entienda, se ignora). */
  equiposRecordados(): string[] {
    try {
      const guardado: unknown = JSON.parse(localStorage.getItem(CLAVE_EQUIPOS) ?? '[]');
      return Array.isArray(guardado) ? guardado.filter((t): t is string => typeof t === 'string').slice(0, EQUIPOS_MAXIMOS) : [];
    } catch {
      return [];
    }
  }

  /** El más nuevo primero; los más viejos se caen al pasar del máximo. */
  private recordarEquipo(token: string): void {
    const lista = [token, ...this.equiposRecordados().filter(t => t !== token)].slice(0, EQUIPOS_MAXIMOS);
    localStorage.setItem(CLAVE_EQUIPOS, JSON.stringify(lista));
  }

  /**
   * Cambia la cuenta sobre la que opera un owner/admin. El backend valida que
   * exista y que no esté archivada en la siguiente petición.
   */
  fijarCuenta(cuenta: CuentaVista | null): void {
    this.cuentaActiva.set(cuenta);
    if (cuenta) {
      localStorage.setItem(CLAVE_CUENTA, cuenta.id);
      localStorage.setItem(CLAVE_ULTIMA_CUENTA, cuenta.id);
    } else localStorage.removeItem(CLAVE_CUENTA);
  }

  /** Rehidrata la sesión al recargar la página (el token vive en localStorage). */
  recuperarSesion(): Observable<{ usuario: UsuarioVista; cuentaActiva: CuentaVista | null }> {
    return this.http
      .get<{ usuario: UsuarioVista; cuentaActiva: CuentaVista | null }>(
        `${environment.apiUrl}sesion/yo`,
      )
      .pipe(
        tap(respuesta => {
          this.usuario.set(respuesta.usuario);
          // Un `user` recibe su cuenta del backend; owner/admin conservan la
          // que eligieron, que el backend no conoce.
          if (respuesta.cuentaActiva) this.fijarCuenta(respuesta.cuentaActiva);
        }),
      );
  }

  /**
   * Refleja en la sesión lo que la persona acaba de cambiar en «Mi cuenta»
   * (nombre, nombre corto, foto), para que el sidebar lo muestre al instante
   * sin recargar. Solo toca esos campos: permisos, rol y cuenta siguen siendo
   * los que dio el servidor. Sin sesión no hace nada.
   */
  actualizarUsuario(cambios: Partial<Pick<UsuarioVista, 'nombreCompleto' | 'nombreCorto' | 'foto'>>): void {
    this.usuario.update(actual => (actual ? { ...actual, ...cambios } : actual));
  }

  /** Guarda la sesión emitida tras entrar o refrescar. */
  guardar(sesion: SesionEmitida): void {
    localStorage.setItem(CLAVE_ACCESO, sesion.accessToken);
    localStorage.setItem(CLAVE_REFRESCO, sesion.refreshToken);
    this.usuario.set(sesion.usuario);
    if (sesion.cuentaActiva) this.fijarCuenta(sesion.cuentaActiva);
  }

  /**
   * Renueva el par de tokens y devuelve el token de acceso nuevo. El refresh es rotatorio: cada uno sirve una vez.
   *
   * - En esta pestaña hay una sola renovación a la vez: quien la pida mientras hay una en curso recibe esa misma.
   *   Otra pestaña puede renovar al mismo tiempo con el mismo refresh; el servidor lo acepta dentro de un margen corto.
   *   Antes de cada intento se mira si otra pestaña ya renovó (el refresh guardado cambió) y, si es así, se usa su token.
   * - Si el servidor no responde (sin red, 502, 503, 504, tiempo agotado u otro fallo que no sea un rechazo), se
   *   reintenta a 1, 2 y 4 s. Si sigue sin responder, el fallo llega a quien pidió y la sesión queda guardada.
   * - Solo un rechazo explícito de la API ({@link esRechazoDeSesion}) limpia la sesión y termina en {@link SesionPerdida}.
   */
  renovar(): Observable<string> {
    if (this.renovacion) return this.renovacion;
    const usado = this.refresco();
    if (!usado) return throwError(() => new SesionPerdida());

    const renovacion = defer(() => {
      const dejado = this.dejadoPorOtraPestana(usado);
      if (dejado) return of(dejado);
      return this.http
        .post<SesionEmitida>(`${environment.apiUrl}sesion/refresco`, { refreshToken: usado })
        .pipe(
          timeout(LIMITE_RENOVACION_MS),
          tap(sesion => this.guardar(sesion)),
          map(sesion => sesion.accessToken),
        );
    }).pipe(
      retry({
        count: ESPERAS_RENOVACION_MS.length,
        delay: (error: unknown, intento: number) =>
          esRechazoDeSesion(error) ? throwError(() => error) : timer(ESPERAS_RENOVACION_MS[intento - 1] ?? 0),
      }),
      catchError((error: unknown) => {
        // Otra pestaña renovó a la vez: su token sirve, no hay sesión perdida.
        const dejado = this.dejadoPorOtraPestana(usado);
        if (dejado) return of(dejado);
        if (esRechazoDeSesion(error)) {
          this.limpiar();
          return throwError(() => new SesionPerdida());
        }
        return throwError(() => comoFalloPasajero(error, `${environment.apiUrl}sesion/refresco`));
      }),
      finalize(() => {
        if (this.renovacion === renovacion) this.renovacion = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.renovacion = renovacion;
    return renovacion;
  }

  /** El token de acceso que dejó otra pestaña al renovar, si el refresh guardado ya no es `usado`. */
  private dejadoPorOtraPestana(usado: string): string | null {
    const actual = this.refresco();
    const token = this.token();
    return actual && actual !== usado && token ? token : null;
  }

  /** Cierra sesión en el backend (revoca el refresh) y limpia el navegador. */
  salir(): Observable<unknown> | null {
    const refreshToken = this.refresco();
    this.limpiar();
    if (!refreshToken) return null;
    return this.http.post(`${environment.apiUrl}sesion/cerrar`, { refreshToken });
  }

  limpiar(): void {
    localStorage.removeItem(CLAVE_ACCESO);
    localStorage.removeItem(CLAVE_REFRESCO);
    localStorage.removeItem(CLAVE_CUENTA);
    this.usuario.set(null);
    this.cuentaActiva.set(null);
  }
}

/**
 * ¿Puede crear, editar o borrar en este módulo? Es `puede` salvo para un rol
 * de solo lectura, que ve el módulo sin cambiar nada. Todo botón que
 * escribe se decide con esto; los que solo muestran, con `puede`. Es una
 * función y no un método para que los dobles de `SesionService` de las pruebas
 * que solo traen `puede` sigan sirviendo (sin `soloLectura`, no es de solo
 * lectura).
 */
export function puedeEscribir(
  sesion: { puede(permiso: CodigoPermiso): boolean; soloLectura?: () => boolean },
  permiso: CodigoPermiso,
): boolean {
  return sesion.puede(permiso) && sesion.soloLectura?.() !== true;
}

/**
 * El fallo pasajero de una renovación, dicho como «sin conexión» (estado 0) cuando podría leerse como sesión rechazada
 * (un 401 o 403 del proxy sin el cuerpo de la API) o no es HTTP (tiempo agotado). Así ni las pantallas ni las guardias lo
 * toman por una sesión cerrada. Un 5xx sigue tal cual.
 */
function comoFalloPasajero(error: unknown, url: string): unknown {
  if (error instanceof HttpErrorResponse && error.status !== 401 && error.status !== 403) return error;
  return new HttpErrorResponse({ status: 0, statusText: 'Sin conexión', url, error: null });
}
