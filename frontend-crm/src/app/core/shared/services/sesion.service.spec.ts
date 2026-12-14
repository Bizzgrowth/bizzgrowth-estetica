import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import type { UsuarioVista } from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';
import { SesionPerdida, SesionService, esRechazoDeSesion } from './sesion.service';

/**
 * «Mi cuenta» refleja en la sesión lo que la persona cambia (nombre, foto),
 * para que el sidebar lo pinte al instante sin recargar. Datos inventados.
 */
describe('SesionService · actualizarUsuario', () => {
  let sesion: SesionService;

  const usuario: UsuarioVista = {
    id: 'u-1',
    nombreCompleto: 'Persona Inventada',
    nombreCorto: null,
    foto: null,
    email: 'persona@ejemplo.invalid',
    rol: 'user',
    cuentaId: 'c-1',
    estado: 'activo',
    permisos: ['perfil:leer', 'perfil:editar'],
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    sesion = TestBed.inject(SesionService);
  });

  it('cambia solo los campos dados y conserva rol y permisos', () => {
    sesion.usuario.set(usuario);
    sesion.actualizarUsuario({ foto: 'data:image/webp;base64,UklGRg==' });
    expect(sesion.usuario()?.foto).toBe('data:image/webp;base64,UklGRg==');
    expect(sesion.usuario()?.permisos).toEqual(usuario.permisos);

    sesion.actualizarUsuario({ nombreCompleto: 'Persona Renombrada', foto: null });
    expect(sesion.usuario()).toEqual({ ...usuario, nombreCompleto: 'Persona Renombrada', foto: null });
  });

  it('sin sesión no crea un usuario', () => {
    sesion.usuario.set(null);
    sesion.actualizarUsuario({ foto: 'data:image/webp;base64,UklGRg==' });
    expect(sesion.usuario()).toBeNull();
  });
});

/** La última negocio usada sobrevive a cerrar la sesión; la que viaja en `X-Cuenta-Id`, no. Datos inventados. */
describe('SesionService · última negocio usada', () => {
  beforeEach(() => {
    localStorage.removeItem('crm.ultimaCuentaId');
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  });

  afterEach(() => localStorage.removeItem('crm.ultimaCuentaId'));

  it('se recuerda al fijar la cuenta y no se borra al limpiar la sesión', () => {
    const sesion = TestBed.inject(SesionService);
    sesion.fijarCuenta({ id: 'c-9', nombre: 'Negocio inventada', zonaHoraria: 'America/Bogota', estado: 'activa' });
    sesion.limpiar();
    expect(sesion.cuentaId()).toBeNull();
    expect(sesion.ultimaCuentaId()).toBe('c-9');
  });
});

/**
 * «Recordar este equipo». El token que da el CRM se guarda en el navegador, sobrevive a cerrar la sesión y
 * viaja solo al entrar. Datos inventados.
 */
describe('SesionService · equipos recordados', () => {
  const CLAVE = 'crm.equiposRecordados';
  const usuario = { id: 'u-1', nombreCompleto: 'Persona Inventada', email: 'p@ejemplo.invalid', rol: 'user', cuentaId: 'c-1', estado: 'activo', permisos: [] };
  const sesionEmitida = { accessToken: 'a', refreshToken: 'r', expiraEn: 900, usuario, cuentaActiva: null };

  beforeEach(() => {
    localStorage.removeItem(CLAVE);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  });

  afterEach(() => {
    localStorage.removeItem(CLAVE);
    localStorage.removeItem('crm.accessToken');
    localStorage.removeItem('crm.refreshToken');
  });

  it('guarda el token al verificar con «Recordar», lo manda al entrar y no se borra al limpiar la sesión', () => {
    const http = TestBed.inject(HttpTestingController);
    const sesion = TestBed.inject(SesionService);

    sesion.verificarMfa('t-1', '123456', true).subscribe();
    const verificar = http.expectOne(r => r.url.endsWith('sesion/mfa'));
    expect(verificar.request.body).toEqual({ ticket: 't-1', codigo: '123456', recordarEquipo: true });
    verificar.flush({ ...sesionEmitida, equipoRecordado: { token: 'token-del-equipo-1234567890', expiraEn: '2026-12-23T00:00:00.000Z' } });
    expect(sesion.equiposRecordados()).toEqual(['token-del-equipo-1234567890']);

    sesion.limpiar();
    sesion.entrar('p@ejemplo.invalid', 'clave-larga-1').subscribe();
    const entrar = http.expectOne(r => r.url.endsWith('sesion'));
    expect(entrar.request.body).toEqual({ email: 'p@ejemplo.invalid', contrasena: 'clave-larga-1', equipos: ['token-del-equipo-1234567890'] });
    entrar.flush({ mfaRequerido: true, ticket: 't-2', expiraEn: 0 });
    http.verify();
  });

  it('lo que no se entiende en el navegador se ignora (no rompe la entrada)', () => {
    localStorage.setItem(CLAVE, '{"no":"es una lista"}');
    const sesion = TestBed.inject(SesionService);
    expect(sesion.equiposRecordados()).toEqual([]);
    localStorage.setItem(CLAVE, 'no es json');
    expect(sesion.equiposRecordados()).toEqual([]);
  });
});

/**
 * La renovación del par de tokens: solo el rechazo explícito de la API cierra la sesión. Un reinicio del servidor (502,
 * 503, 504, red caída, tiempo agotado, un 401 del proxy sin el cuerpo de la API) se reintenta a 1, 2 y 4 s y, si no se
 * logra, el fallo llega a quien pidió con la sesión guardada. Datos inventados.
 */
describe('SesionService · renovar', () => {
  const URL_REFRESCO = `${environment.apiUrl}sesion/refresco`;
  const usuario = { id: 'u-1', nombreCompleto: 'Persona Inventada', email: 'p@ejemplo.invalid', rol: 'user', cuentaId: 'c-1', estado: 'activo', permisos: [] };
  const emitida = (n: number) => ({ accessToken: `acceso-${n}`, refreshToken: `renovacion-${n}`, expiraEn: 900, usuario, cuentaActiva: null });
  const cuerpoApi = { codigo: 'no_autenticado', mensaje: 'La sesión ya no es válida.', detalles: [], solicitudId: 's-1' };

  let sesion: SesionService;
  let servidor: HttpTestingController;

  beforeEach(() => {
    localStorage.setItem('crm.accessToken', 'acceso-0');
    localStorage.setItem('crm.refreshToken', 'renovacion-0');
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    sesion = TestBed.inject(SesionService);
    servidor = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    servidor.verify();
    localStorage.removeItem('crm.accessToken');
    localStorage.removeItem('crm.refreshToken');
    localStorage.removeItem('crm.cuentaId');
  });

  it('un 502 al renovar no borra la sesión: cuatro intentos (1, 2 y 4 s de espera) y el fallo llega tal cual', fakeAsync(() => {
    let fallo: unknown;
    sesion.renovar().subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_REFRESCO).flush(null, { status: 502, statusText: 'Bad Gateway' });
    for (const espera of [1_000, 2_000, 4_000]) {
      tick(espera);
      servidor.expectOne(URL_REFRESCO).flush(null, { status: 502, statusText: 'Bad Gateway' });
    }
    tick(10_000);
    servidor.expectNone(URL_REFRESCO);
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(502);
    expect(sesion.token()).toBe('acceso-0');
    expect(sesion.refresco()).toBe('renovacion-0');
  }));

  it('un 401 de la API borra la sesión y termina en SesionPerdida, sin reintentar', fakeAsync(() => {
    let fallo: unknown;
    sesion.renovar().subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_REFRESCO).flush(cuerpoApi, { status: 401, statusText: 'Unauthorized' });
    tick(10_000);
    servidor.expectNone(URL_REFRESCO);
    expect(fallo).toEqual(jasmine.any(SesionPerdida));
    expect(sesion.token()).toBeNull();
    expect(sesion.refresco()).toBeNull();
  }));

  it('un 401 del proxy sin cuerpo de la API no borra la sesión: se reintenta y sale como «sin conexión»', fakeAsync(() => {
    let fallo: unknown;
    sesion.renovar().subscribe({ error: (e: unknown) => (fallo = e) });
    servidor.expectOne(URL_REFRESCO).flush('<html>401</html>', { status: 401, statusText: 'Unauthorized' });
    for (const espera of [1_000, 2_000, 4_000]) {
      tick(espera);
      servidor.expectOne(URL_REFRESCO).flush('<html>401</html>', { status: 401, statusText: 'Unauthorized' });
    }
    expect(fallo instanceof HttpErrorResponse && fallo.status).toBe(0);
    expect(sesion.token()).toBe('acceso-0');
    expect(sesion.refresco()).toBe('renovacion-0');
  }));

  it('un 503 y luego la API vuelve: guarda el par nuevo con el mismo refresh enviado en cada intento', fakeAsync(() => {
    let token: string | undefined;
    sesion.renovar().subscribe(t => (token = t));
    servidor.expectOne(URL_REFRESCO).flush(null, { status: 503, statusText: 'Service Unavailable' });
    tick(1_000);
    const segundo = servidor.expectOne(URL_REFRESCO);
    expect(segundo.request.body).toEqual({ refreshToken: 'renovacion-0' });
    segundo.flush(emitida(1));
    expect(token).toBe('acceso-1');
    expect(sesion.refresco()).toBe('renovacion-1');
  }));

  it('dos renovaciones a la vez en la pestaña: una sola petición y las dos reciben el mismo token', fakeAsync(() => {
    const tokens: string[] = [];
    sesion.renovar().subscribe(t => tokens.push(t));
    sesion.renovar().subscribe(t => tokens.push(t));
    servidor.expectOne(URL_REFRESCO).flush(emitida(1));
    expect(tokens).toEqual(['acceso-1', 'acceso-1']);
    // Terminada, la siguiente renovación vuelve a pedir con el refresh nuevo.
    sesion.renovar().subscribe(t => tokens.push(t));
    const otra = servidor.expectOne(URL_REFRESCO);
    expect(otra.request.body).toEqual({ refreshToken: 'renovacion-1' });
    otra.flush(emitida(2));
    expect(tokens[2]).toBe('acceso-2');
  }));

  it('otra pestaña renovó mientras esta esperaba un reintento: usa su token, sin pedir otra vez', fakeAsync(() => {
    let token: string | undefined;
    sesion.renovar().subscribe(t => (token = t));
    servidor.expectOne(URL_REFRESCO).flush(null, { status: 502, statusText: 'Bad Gateway' });
    localStorage.setItem('crm.accessToken', 'acceso-otra');
    localStorage.setItem('crm.refreshToken', 'renovacion-otra');
    tick(1_000);
    servidor.expectNone(URL_REFRESCO);
    expect(token).toBe('acceso-otra');
  }));

  it('otra pestaña renovó a la vez y la API rechaza el refresh viejo: se usa el de la otra, no se cierra', fakeAsync(() => {
    let token: string | undefined;
    sesion.renovar().subscribe(t => (token = t));
    const peticion = servidor.expectOne(URL_REFRESCO);
    localStorage.setItem('crm.accessToken', 'acceso-otra');
    localStorage.setItem('crm.refreshToken', 'renovacion-otra');
    peticion.flush(cuerpoApi, { status: 401, statusText: 'Unauthorized' });
    expect(token).toBe('acceso-otra');
    expect(sesion.refresco()).toBe('renovacion-otra');
  }));

  it('qué cuenta como rechazo: 400, 401 o 403 con el cuerpo de la API; nada más', () => {
    const error = (status: number, cuerpo: unknown) => new HttpErrorResponse({ status, error: cuerpo });
    expect(esRechazoDeSesion(error(401, cuerpoApi))).toBeTrue();
    expect(esRechazoDeSesion(error(403, cuerpoApi))).toBeTrue();
    expect(esRechazoDeSesion(error(400, { ...cuerpoApi, codigo: 'validacion' }))).toBeTrue();
    expect(esRechazoDeSesion(error(401, null))).toBeFalse();
    expect(esRechazoDeSesion(error(401, '<html>401</html>'))).toBeFalse();
    expect(esRechazoDeSesion(error(502, cuerpoApi))).toBeFalse();
    expect(esRechazoDeSesion(error(0, null))).toBeFalse();
    expect(esRechazoDeSesion(new Error('Timeout'))).toBeFalse();
  });
});
