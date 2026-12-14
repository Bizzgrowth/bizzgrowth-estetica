import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, type Observable, of, throwError } from 'rxjs';
import { CuentasService } from '../../core/shared/services/cuentas.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { EntrarComponent } from './entrar.component';

/**
 * Login tras un cierre por inactividad: `/entrar?motivo=inactividad` explica
 * por qué se cerró, como aviso informativo y no de error.
 */
describe('EntrarComponent · aviso de cierre por inactividad', () => {
  async function abrir(url: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'entrar', component: EntrarComponent }]),
        // Sin sesión: el login no redirige al panel.
        { provide: SesionService, useValue: { token: () => null, autenticado: () => false } },
        { provide: CuentasService, useValue: {} },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, EntrarComponent);
    harness.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  }

  it('con ?motivo=inactividad avisa arriba del formulario, como información', async () => {
    const pagina = await abrir('/entrar?motivo=inactividad');
    const aviso = pagina.querySelector('[data-motivo-inactividad]');

    expect(aviso?.textContent?.trim()).toBe('Cerramos tu sesión por inactividad. Vuelve a ingresar.');
    expect(aviso?.classList).toContain('entrar__info');
    expect(aviso?.getAttribute('role')).toBe('status');
    // Va antes del formulario, no dentro ni después.
    const formulario = pagina.querySelector('form');
    expect(formulario).not.toBeNull();
    expect(aviso!.compareDocumentPosition(formulario!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sin el parámetro no enseña el aviso', async () => {
    expect((await abrir('/entrar')).querySelector('[data-motivo-inactividad]')).toBeNull();
  });

  it('con otro motivo tampoco', async () => {
    expect((await abrir('/entrar?motivo=otra-cosa')).querySelector('[data-motivo-inactividad]')).toBeNull();
  });

  it('avisa, después del formulario, que se registran accesos y acciones 12 meses y que no se guarda la ubicación', async () => {
    const pagina = await abrir('/entrar');
    const aviso = pagina.querySelector('[data-aviso-accesos]');
    expect(aviso?.textContent).toContain('registramos cada acceso y las acciones importantes');
    // QA: sin citar la ley por su número en la interfaz.
    expect(aviso?.textContent).toContain('12 meses, como pide la ley de protección de datos');
    expect(aviso?.textContent).not.toContain('1581');
    expect(aviso?.textContent).toContain('No registramos tu ubicación');
    const formulario = pagina.querySelector('form')!;
    expect(formulario.compareDocumentPosition(aviso!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

/**
 * Owner/admin no traen cuenta en el token. Antes se les mostraba un paso
 * «Elige la cuenta» (aparecía un momento mientras cargaba la lista, aunque
 * hubiera una sola); ahora entran directo con la última negocio que usaron en
 * este navegador si sigue activa o, si no, con la primera activa (decisión del
 * usuario). Si no hay con cuál entrar, `salir()` revoca también
 * el token de refresco.
 */
describe('EntrarComponent · owner/admin entran sin elegir negocio', () => {
  const negocio = (id: string, estado: string) => ({ id, nombre: `Negocio ${id}`, estado });

  function montar(listar: () => Observable<unknown>, ultimaCuenta: string | null = null) {
    const salir = jasmine.createSpy('salir').and.returnValue(of(null));
    const sesion = {
      token: () => null,
      autenticado: () => false,
      entrar: jasmine.createSpy('entrar').and.returnValue(of({ cuentaActiva: null })),
      fijarCuenta: jasmine.createSpy('fijarCuenta'),
      marcarEntrada: jasmine.createSpy('marcarEntrada'),
      limpiar: jasmine.createSpy('limpiar'),
      salir,
      ultimaCuentaId: () => ultimaCuenta,
    };
    const cuentas = { listar: jasmine.createSpy('listar').and.callFake(listar) };
    TestBed.configureTestingModule({
      imports: [EntrarComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: SesionService, useValue: sesion },
        { provide: CuentasService, useValue: cuentas },
      ],
    });
    const fixture = TestBed.createComponent(EntrarComponent);
    const navegar = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.formulario.setValue({ email: 'owner@ejemplo.test', contrasena: 'clave-de-prueba' });
    c.enviar();
    fixture.detectChanges();
    return { c, sesion, navegar, pagina: fixture.nativeElement as HTMLElement };
  }

  it('con varias negocios entra con la primera activa y nunca muestra un selector', () => {
    const { c, sesion, navegar, pagina } = montar(() =>
      of({ items: [negocio('a', 'archivada'), negocio('b', 'activa'), negocio('c', 'activa')] }),
    );
    expect(sesion.fijarCuenta).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 'b' }));
    expect(sesion.marcarEntrada).toHaveBeenCalled();
    expect(navegar).toHaveBeenCalledWith(['/panel']);
    expect(c.paso()).toBe('credenciales');
    expect(pagina.querySelector('select, app-selector')).toBeNull();
  });

  it('prefiere la última negocio usada si sigue activa', () => {
    const lista = { items: [negocio('a', 'archivada'), negocio('b', 'activa'), negocio('c', 'activa')] };
    const { sesion } = montar(() => of(lista), 'c');
    expect(sesion.fijarCuenta).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 'c' }));
  });

  it('si la última negocio usada ya no está activa, entra con la primera activa', () => {
    const lista = { items: [negocio('a', 'archivada'), negocio('b', 'activa')] };
    const { sesion } = montar(() => of(lista), 'a');
    expect(sesion.fijarCuenta).toHaveBeenCalledOnceWith(jasmine.objectContaining({ id: 'b' }));
  });

  it('mientras carga la lista no cambia de pantalla: el botón sigue enviando', () => {
    const { c, navegar, pagina } = montar(() => NEVER);
    expect(c.paso()).toBe('credenciales');
    expect(c.enviando()).toBeTrue();
    expect(pagina.querySelector('select, app-selector')).toBeNull();
    expect(navegar).not.toHaveBeenCalled();
  });

  it('sin negocio activa cierra la sesión recién abierta y lo explica en el formulario', () => {
    const { c, sesion, navegar } = montar(() => of({ items: [negocio('a', 'archivada')] }));
    expect(sesion.salir).toHaveBeenCalled();
    expect(navegar).not.toHaveBeenCalled();
    expect(c.paso()).toBe('credenciales');
    expect(c.enviando()).toBeFalse();
    expect(c.error()).toBe('No hay ninguna negocio activa para administrar.');
  });

  it('si la lista falla, vuelve al formulario con el aviso', () => {
    const { c, sesion } = montar(() => throwError(() => new Error('red')));
    expect(sesion.salir).toHaveBeenCalled();
    expect(c.error()).toBe('No pudimos cargar los negocios.');
  });
});

/**
 * (como el proyecto Inmobiliaria): el segundo paso pide el código de la app, deja cambiar a un código de
 * recuperación, ofrece «Recordar este equipo durante 30 días» y, si se entró con un código de papel, dice cuántos quedan.
 */
describe('EntrarComponent · segundo paso', () => {
  function montar(respuesta: Record<string, unknown> = {}) {
    const sesion = {
      token: () => null,
      autenticado: () => false,
      entrar: jasmine.createSpy('entrar').and.returnValue(of({ mfaRequerido: true, ticket: 't-1', expiraEn: 0 })),
      verificarMfa: jasmine.createSpy('verificarMfa').and.returnValue(of({ cuentaActiva: { id: 'c-1' }, ...respuesta })),
      marcarEntrada: jasmine.createSpy('marcarEntrada'),
      limpiar: jasmine.createSpy('limpiar'),
    };
    const notificador = { aviso: jasmine.createSpy('aviso'), exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    TestBed.configureTestingModule({
      imports: [EntrarComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: SesionService, useValue: sesion },
        { provide: CuentasService, useValue: {} },
        { provide: NotificadorService, useValue: notificador },
      ],
    });
    const fixture = TestBed.createComponent(EntrarComponent);
    spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.formulario.setValue({ email: 'asesora@ejemplo.test', contrasena: 'clave-de-prueba' });
    c.enviar();
    fixture.detectChanges();
    return { c, sesion, notificador, fixture, pagina: fixture.nativeElement as HTMLElement };
  }

  it('con la app: solo dígitos; «Recordar este equipo» viaja al verificar', () => {
    const { c, sesion, pagina, fixture } = montar();
    expect(c.paso()).toBe('mfa');
    const recordar = pagina.querySelector<HTMLInputElement>('[data-recordar-equipo] input')!;
    expect(recordar.checked).toBeFalse();
    recordar.click();
    fixture.detectChanges();
    c.formularioMfa.controls.codigo.setValue('12 3a456');
    c.limpiarCodigo();
    expect(c.formularioMfa.controls.codigo.value).toBe('123456');
    c.verificarMfa();
    expect(sesion.verificarMfa).toHaveBeenCalledOnceWith('t-1', '123456', true);
  });

  it('«Usar un código de recuperación» cambia el campo y acepta letras y guion', () => {
    const { c, sesion, pagina, fixture } = montar();
    pagina.querySelector<HTMLButtonElement>('[data-usar-recuperacion]')!.click();
    fixture.detectChanges();
    expect(c.usarRecuperacion()).toBeTrue();
    const campo = pagina.querySelector<HTMLInputElement>('#entrar-codigo')!;
    expect(campo.getAttribute('inputmode')).toBe('text');
    expect(campo.placeholder).toBe('ABCDE-FGHJK');
    c.formularioMfa.controls.codigo.setValue('abcde-fghjk');
    c.limpiarCodigo();
    expect(c.formularioMfa.controls.codigo.value).toBe('abcde-fghjk');
    c.verificarMfa();
    expect(sesion.verificarMfa).toHaveBeenCalledOnceWith('t-1', 'abcde-fghjk', false);
  });

  it('entró con un código de recuperación: avisa cuántos le quedan', () => {
    const { c, notificador } = montar({ codigosRecuperacionRestantes: 2 });
    c.formularioMfa.controls.codigo.setValue('ABCDE-FGHJK');
    c.verificarMfa();
    expect(notificador.aviso).toHaveBeenCalledOnceWith(jasmine.stringContaining('quedan 2 códigos'));
  });

  it('con el código de la app no hay aviso de códigos', () => {
    const { c, notificador } = montar();
    c.formularioMfa.controls.codigo.setValue('123456');
    c.verificarMfa();
    expect(notificador.aviso).not.toHaveBeenCalled();
  });
});

/**
 * Código de seguridad exigido y todavía sin activar: al entrar con la contraseña, el CRM lleva directo a activarlo (QR,
 * código y códigos de respaldo) y desde ahí entra. Nadie queda afuera: la sesión no se cierra.
 */
describe('EntrarComponent · código de seguridad por activar', () => {
  function montar(emitida: Record<string, unknown>, listar: () => Observable<unknown> = () => of({ items: [] })) {
    const sesion = {
      token: () => null,
      autenticado: () => false,
      entrar: jasmine.createSpy('entrar').and.returnValue(of(emitida)),
      fijarCuenta: jasmine.createSpy('fijarCuenta'),
      marcarEntrada: jasmine.createSpy('marcarEntrada'),
      limpiar: jasmine.createSpy('limpiar'),
      salir: jasmine.createSpy('salir').and.returnValue(of(null)),
      ultimaCuentaId: () => null,
    };
    const cuentas = { listar: jasmine.createSpy('listar').and.callFake(listar) };
    TestBed.configureTestingModule({
      imports: [EntrarComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: SesionService, useValue: sesion },
        { provide: CuentasService, useValue: cuentas },
      ],
    });
    const fixture = TestBed.createComponent(EntrarComponent);
    const router = TestBed.inject(Router);
    const navegar = spyOn(router, 'navigate').and.resolveTo(true);
    const navegarUrl = spyOn(router, 'navigateByUrl').and.resolveTo(true);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.formulario.setValue({ email: 'direccion@ejemplo.test', contrasena: 'clave-de-prueba' });
    c.enviar();
    fixture.detectChanges();
    return { c, sesion, cuentas, navegar, navegarUrl };
  }

  it('Dirección sin código el día exigido: va directo a activarlo, sin pedir la lista de negocios ni cerrar la sesión', () => {
    const { c, sesion, cuentas, navegar, navegarUrl } = montar({ cuentaActiva: null, mfaPorActivar: true });
    expect(navegarUrl).toHaveBeenCalledOnceWith('/activar-codigo');
    expect(cuentas.listar).not.toHaveBeenCalled();
    expect(navegar).not.toHaveBeenCalled();
    expect(sesion.salir).not.toHaveBeenCalled();
    expect(c.error()).toBe('');
  });

  it('una persona del equipo sin código el día exigido: igual, a activarlo antes que al panel', () => {
    const { navegar, navegarUrl } = montar({ cuentaActiva: { id: 'c-1' }, mfaPorActivar: true });
    expect(navegarUrl).toHaveBeenCalledOnceWith('/activar-codigo');
    expect(navegar).not.toHaveBeenCalled();
  });

  it('si la lista de negocios responde que falta el código, lleva a activarlo y no cierra la sesión', () => {
    const { c, sesion, navegarUrl } = montar({ cuentaActiva: null }, () =>
      throwError(() => ({ codigo: 'mfa_requerida', mensaje: 'Activa tu código.', detalles: [], solicitudId: null, estado: 403 })),
    );
    expect(navegarUrl).toHaveBeenCalledWith('/activar-codigo');
    expect(sesion.salir).not.toHaveBeenCalled();
    expect(c.enviando()).toBeFalse();
  });
});
