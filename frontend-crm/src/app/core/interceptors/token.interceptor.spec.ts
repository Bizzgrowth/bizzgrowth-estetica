import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { environment } from '../../../environments/environment';
import { LIMITE_RENOVACION_MS } from '../shared/services/sesion.service';
import { tokenInterceptor } from './token.interceptor';

/**
 * Un reinicio de la API no cierra la sesión del panel: si renovar falla porque el servidor no responde (red caída, 502,
 * 503, 504, tiempo agotado, un 401 del proxy sin el cuerpo de la API), se reintenta a 1, 2 y 4 s y, si no se logra, el
 * error llega a la pantalla con la sesión guardada. Solo el rechazo explícito de la API lleva a /entrar. Datos inventados.
 */
describe('tokenInterceptor · renovación ante un reinicio del servidor', () => {
  const API = environment.apiUrl;
  const URL_DATOS = `${API}clientes`;
  const URL_REFRESCO = `${API}sesion/refresco`;
  const usuario = { id: 'u-1', nombreCompleto: 'Persona Inventada', email: 'p@ejemplo.invalid', rol: 'user', cuentaId: 'c-1', estado: 'activo', permisos: [] };
  const emitida = (n: number) => ({ accessToken: `acceso-${n}`, refreshToken: `renovacion-${n}`, expiraEn: 900, usuario, cuentaActiva: null });
  const cuerpoApi = { codigo: 'no_autenticado', mensaje: 'La sesión ya no es válida.', detalles: [], solicitudId: 's-1' };
  const vencido = { status: 401, statusText: 'Unauthorized' };

  let http: HttpClient;
  let servidor: HttpTestingController;
  let navegar: jasmine.Spy;

  beforeEach(() => {
    localStorage.setItem('crm.accessToken', 'acceso-0');
    localStorage.setItem('crm.refreshToken', 'renovacion-0');
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([tokenInterceptor])), provideHttpClientTesting(), provideRouter([])],
    });
    http = TestBed.inject(HttpClient);
    servidor = TestBed.inject(HttpTestingController);
    navegar = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  afterEach(() => {
    servidor.verify();
    localStorage.removeItem('crm.accessToken');
    localStorage.removeItem('crm.refreshToken');
    localStorage.removeItem('crm.cuentaId');
  });

  /** Responde los cuatro intentos de renovación (el primero y tres reintentos a 1, 2 y 4 s) con `responder`. */
  function renovacionSinRespuesta(responder: (intento: number) => void): void {
    responder(1);
    for (const [i, espera] of [1_000, 2_000, 4_000].entries()) {
      tick(espera - 1);
      servidor.expectNone(URL_REFRESCO);
      tick(1);
      responder(i + 2);
    }
  }

  it('un 502 al renovar no borra la sesión: reintenta a 1, 2 y 4 s y el error llega a la pantalla', fakeAsync(() => {
    let fallo: unknown;
    http.get(URL_DATOS).subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    renovacionSinRespuesta(() => servidor.expectOne(URL_REFRESCO).flush('<html>502</html>', { status: 502, statusText: 'Bad Gateway' }));
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(502);
    expect(localStorage.getItem('crm.accessToken')).toBe('acceso-0');
    expect(localStorage.getItem('crm.refreshToken')).toBe('renovacion-0');
    expect(navegar).not.toHaveBeenCalled();
  }));

  it('un 502 y luego la API vuelve: renueva, repite la petición con el token nuevo y sigue', fakeAsync(() => {
    let datos: unknown;
    http.get(URL_DATOS).subscribe(d => (datos = d));
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    servidor.expectOne(URL_REFRESCO).flush(null, { status: 502, statusText: 'Bad Gateway' });
    tick(1_000);
    servidor.expectOne(URL_REFRESCO).error(new ProgressEvent('error'));
    tick(2_000);
    const refresco = servidor.expectOne(URL_REFRESCO);
    expect(refresco.request.body).toEqual({ refreshToken: 'renovacion-0' });
    refresco.flush(emitida(1));
    const repetida = servidor.expectOne(URL_DATOS);
    expect(repetida.request.headers.get('Authorization')).toBe('Bearer acceso-1');
    repetida.flush({ items: [] });
    expect(datos).toEqual({ items: [] });
    expect(localStorage.getItem('crm.refreshToken')).toBe('renovacion-1');
    expect(navegar).not.toHaveBeenCalled();
  }));

  it('un 401 de la API al renovar sí borra la sesión y lleva a /entrar, sin reintentar', fakeAsync(() => {
    let fallo: unknown;
    http.get(URL_DATOS).subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    servidor.expectOne(URL_REFRESCO).flush(cuerpoApi, vencido);
    tick(10_000);
    servidor.expectNone(URL_REFRESCO);
    expect(localStorage.getItem('crm.accessToken')).toBeNull();
    expect(localStorage.getItem('crm.refreshToken')).toBeNull();
    expect(navegar).toHaveBeenCalledOnceWith(['/entrar']);
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(401);
  }));

  it('un 401 del proxy sin el cuerpo de la API no borra la sesión; llega como «sin conexión»', fakeAsync(() => {
    let fallo: unknown;
    http.get(URL_DATOS).subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    renovacionSinRespuesta(() => servidor.expectOne(URL_REFRESCO).flush('<html>401</html>', vencido));
    expect(localStorage.getItem('crm.accessToken')).toBe('acceso-0');
    expect(localStorage.getItem('crm.refreshToken')).toBe('renovacion-0');
    expect(navegar).not.toHaveBeenCalled();
    // Como estado 0, ni la guardia ni las pantallas lo toman por una sesión cerrada.
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(0);
  }));

  it('tiempo agotado al renovar: reintenta y, cuando contesta, sigue', fakeAsync(() => {
    let datos: unknown;
    http.get(URL_DATOS).subscribe(d => (datos = d));
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    const colgada = servidor.expectOne(URL_REFRESCO);
    tick(LIMITE_RENOVACION_MS);
    expect(colgada.cancelled).toBeTrue();
    tick(1_000);
    servidor.expectOne(URL_REFRESCO).flush(emitida(1));
    servidor.expectOne(URL_DATOS).flush({ items: [] });
    expect(datos).toEqual({ items: [] });
    expect(navegar).not.toHaveBeenCalled();
  }));

  it('dos peticiones con 401 a la vez: una sola renovación y las dos se repiten con el token nuevo', fakeAsync(() => {
    const datos: unknown[] = [];
    http.get(URL_DATOS).subscribe(d => datos.push(d));
    http.get(`${API}leads`).subscribe(d => datos.push(d));
    servidor.expectOne(URL_DATOS).flush(cuerpoApi, vencido);
    servidor.expectOne(`${API}leads`).flush(cuerpoApi, vencido);
    servidor.expectOne(URL_REFRESCO).flush(emitida(1));
    for (const url of [URL_DATOS, `${API}leads`]) {
      const repetida = servidor.expectOne(url);
      expect(repetida.request.headers.get('Authorization')).toBe('Bearer acceso-1');
      repetida.flush({ url });
    }
    expect(datos.length).toBe(2);
  }));

  it('otra pestaña ya renovó: se repite con su token, sin renovar otra vez', fakeAsync(() => {
    let datos: unknown;
    http.get(URL_DATOS).subscribe(d => (datos = d));
    const primera = servidor.expectOne(URL_DATOS);
    localStorage.setItem('crm.accessToken', 'acceso-otra');
    localStorage.setItem('crm.refreshToken', 'renovacion-otra');
    primera.flush(cuerpoApi, vencido);
    servidor.expectNone(URL_REFRESCO);
    const repetida = servidor.expectOne(URL_DATOS);
    expect(repetida.request.headers.get('Authorization')).toBe('Bearer acceso-otra');
    repetida.flush({ items: [] });
    expect(datos).toEqual({ items: [] });
  }));

  it('un 502 en una petición normal pasa tal cual: ni renueva, ni reintenta, ni toca la sesión', fakeAsync(() => {
    let fallo: unknown;
    http.get(URL_DATOS).subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_DATOS).flush(null, { status: 502, statusText: 'Bad Gateway' });
    tick(10_000);
    servidor.expectNone(URL_DATOS);
    servidor.expectNone(URL_REFRESCO);
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(502);
    expect(localStorage.getItem('crm.accessToken')).toBe('acceso-0');
  }));
});
