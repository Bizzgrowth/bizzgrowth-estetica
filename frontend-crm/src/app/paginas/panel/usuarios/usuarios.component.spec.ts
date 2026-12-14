import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CodigoPermiso, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { RestablecerService } from '../../../core/shared/services/restablecer.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { UsuariosComponent } from './usuarios.component';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Verificación final de: suspender o retirar exige
 * `usuario:suspender`, que es de plataforma. Un ADMIN de negocio tiene
 * `usuario:editar` pero no ese permiso, y el menú le ofrecía opciones que el
 * servidor rechaza.
 *
 * La lista va por la caché común: sin botón «Actualizar», lo que invalide
 * `usuarios` se vuelve a pedir y un refresco que falla no la quita.
 */

const COMPANERA: UsuarioVista = {
  id: 'u-2',
  nombreCompleto: 'Compañera Ruiz',
  email: 'c@negocio.co',
  rol: 'user',
  cuentaId: 'c-1',
  estado: 'activo',
  permisos: [],
  rolNegocio: 'ASESOR',
};

/** Lista con los tres roles y dos estados, para los filtros. */
const EQUIPO: UsuarioVista[] = [
  COMPANERA,
  { ...COMPANERA, id: 'u-3', nombreCompleto: 'Sofía Gómez', email: 'sofia@negocio.co', estado: 'suspendido' },
  { ...COMPANERA, id: 'u-4', nombreCompleto: 'Andrés Díaz', email: 'admin@negocio.co', rol: 'admin', cuentaId: null, rolNegocio: null },
];

describe('UsuariosComponent · menú de estado', () => {
  let fixture: ComponentFixture<UsuariosComponent>;
  let listar: jasmine.Spy;

  async function montar(permisos: CodigoPermiso[], items: UsuarioVista[] = [COMPANERA]): Promise<void> {
    listar = jasmine.createSpy('listar').and.returnValue(of({ items }));
    await TestBed.configureTestingModule({
      imports: [UsuariosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: UsuariosService, useValue: { listar } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            usuario: () => ({ id: 'u-1' }),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            cuentaActiva: () => null,
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: RestablecerService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(UsuariosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function menuEstado(): HTMLElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector('[data-cambiar-estado]');
  }

  it('con usuario:editar pero sin usuario:suspender no ofrece el menú de estado', async () => {
    await montar(['usuario:leer']);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Compañera Ruiz');
    expect(menuEstado()).toBeNull();
  });

  it('con usuario:editar y usuario:suspender sí lo ofrece', async () => {
    await montar(['usuario:leer', 'usuario:suspender']);
    expect(menuEstado()).not.toBeNull();
  });

  it('sin «Actualizar»: lo que invalida `usuarios` se vuelve a pedir; si falla, la lista se queda', async () => {
    await montar(['usuario:leer']);
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Actualizar');
    listar.and.returnValue(throwError(() => ({ codigo: 'caido', mensaje: 'Caído', detalles: [], solicitudId: null, estado: 503 })));
    TestBed.inject(AlmacenDatos).invalidar('usuarios');
    fixture.detectChanges();
    expect(listar).toHaveBeenCalledTimes(2);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Compañera Ruiz');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-sin-actualizar]')).not.toBeNull();
  });

  // ── Rediseño ────────────────────────────────────────────

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function filas(): string[] {
    return [...raiz().querySelectorAll('[data-fila-usuario] th')].map(celda => celda.textContent?.trim() ?? '');
  }

  function escribir(texto: string): void {
    const buscar = raiz().querySelector<HTMLInputElement>('[data-buscar]');
    if (!buscar) throw new Error('no está el buscador');
    buscar.value = texto;
    buscar.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function elegir(selector: string, valor: string): void {
    elegirOpcion(raiz(), selector, valor);
    fixture.detectChanges();
  }

  it('«Nuevo usuario» lleva el + dentro de la envoltura que lo alinea con el texto', async () => {
    await montar(['usuario:leer', 'usuario:crear']);
    const boton = raiz().querySelector('[data-nuevo-usuario]');
    expect(boton?.querySelector('.boton app-icono')).not.toBeNull();
  });

  it('busca por nombre sin tildes y por correo', async () => {
    await montar(['usuario:leer'], EQUIPO);
    escribir('sofia');
    expect(filas().length).toBe(1);
    expect(filas()[0]).toContain('Sofía Gómez');
    escribir('ADMIN@');
    expect(filas().length).toBe(1);
    expect(filas()[0]).toContain('Andrés Díaz');
  });

  it('filtra por rol y por estado con opciones que salen de la lista', async () => {
    await montar(['usuario:leer'], EQUIPO);
    const opcionesRol = opcionesDelSelector(raiz(), '[data-filtro-rol]').map(o => o.valor);
    // «Todos» más los dos roles de cuenta que hay; Dirección no está en la lista y no se ofrece.
    expect(opcionesRol).toEqual(['', 'admin', 'ASESOR']);
    const nombres = opcionesDelSelector(raiz(), '[data-filtro-rol]').map(o => o.texto);
    expect(nombres).toEqual(['Todos', 'Administración', 'Asesor comercial']);
    elegir('[data-filtro-rol]', 'admin');
    expect(filas().length).toBe(1);
    elegir('[data-filtro-rol]', '');
    elegir('[data-filtro-estado]', 'suspendido');
    expect(filas().length).toBe(1);
    expect(filas()[0]).toContain('Sofía Gómez');
    expect(raiz().querySelector('[data-conteo]')?.textContent).toContain('1 de 3');
  });

  it('sin nada que elegir no muestra los selectores de rol ni de estado', async () => {
    await montar(['usuario:leer']);
    expect(raiz().querySelector('[data-buscar]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-rol]')).toBeNull();
    expect(raiz().querySelector('[data-filtro-estado]')).toBeNull();
  });

  it('sin coincidencias muestra el vacío de filtros, y «Quitar filtros» devuelve la lista', async () => {
    await montar(['usuario:leer'], EQUIPO);
    expect(raiz().querySelector('[data-quitar-filtros]')).toBeNull();
    escribir('nadie-con-este-nombre');
    expect(filas().length).toBe(0);
    expect(raiz().querySelector('[data-sin-resultados]')).not.toBeNull();
    raiz().querySelector<HTMLButtonElement>('[data-quitar-filtros]')?.click();
    fixture.detectChanges();
    expect(filas().length).toBe(3);
    expect(raiz().querySelector('[data-quitar-filtros]')).toBeNull();
  });

  it('la columna de rol dice el rol de la cuenta, no «Equipo»', async () => {
    await montar(['usuario:leer'], EQUIPO);
    const roles = [...raiz().querySelectorAll('[data-rol-cuenta]')].map(celda => celda.textContent?.trim());
    expect(roles).toEqual(['Asesor comercial', 'Asesor comercial', 'Administración']);
  });

  it('el texto largo se recorta con su valor completo en el title', async () => {
    await montar(['usuario:leer']);
    const correo = raiz().querySelector('.celda-correo .recorte');
    expect(correo?.getAttribute('title')).toBe('c@negocio.co');
  });
});

/**
 * «Cambiar el nombre» y «Restablecer contraseña» en
 * Equipo. Mismo permiso que sus rutas (`usuario:leer`, sin ser de solo
 * lectura) y las mismas reglas por persona que `casos-restablecer.ts`. Datos
 * inventados.
 */
describe('UsuariosComponent · cambiar el nombre y restablecer la contraseña', () => {
  let fixture: ComponentFixture<UsuariosComponent>;
  let actualizar: jasmine.Spy;
  let generar: jasmine.Spy;

  const SUPERVISORA: UsuarioVista = { ...COMPANERA, id: 'u-5', nombreCompleto: 'Supervisora Prueba', rolNegocio: 'SUPERVISOR' };
  const ADMINISTRACION: UsuarioVista = { ...COMPANERA, id: 'u-6', nombreCompleto: 'Administración Prueba', rol: 'admin', cuentaId: null, rolNegocio: null };
  const DIRECCION: UsuarioVista = { ...COMPANERA, id: 'u-7', nombreCompleto: 'Dirección Prueba', rol: 'owner', cuentaId: null, rolNegocio: null };
  const YO: UsuarioVista = { ...COMPANERA, id: 'u-1', nombreCompleto: 'Yo Misma' };

  async function montar(permisos: CodigoPermiso[], items: UsuarioVista[], soloLectura = false): Promise<void> {
    actualizar = jasmine.createSpy('actualizar').and.returnValue(of({ ...COMPANERA, nombreCompleto: 'Compañera Ruiz Díaz' }));
    generar = jasmine
      .createSpy('generar')
      .and.returnValue(of({ token: 't'.repeat(43), expiraEn: '2026-11-22T20:00:00.000Z', usuario: 'Compañera Ruiz' }));
    await TestBed.configureTestingModule({
      imports: [UsuariosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: UsuariosService, useValue: { listar: () => of({ items }), actualizar } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            soloLectura: () => soloLectura,
            usuario: () => ({ id: 'u-1' }),
            cuentaActiva: () => null,
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: RestablecerService, useValue: { generar } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(UsuariosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  /** Los nombres de las filas que tienen ese botón. */
  function conBoton(selector: string): string[] {
    return [...raiz().querySelectorAll('[data-fila-usuario]')]
      .filter(fila => fila.querySelector(selector))
      .map(fila => fila.querySelector('th .recorte')?.textContent?.trim() ?? '');
  }

  it('con Usuarios (ADMIN de negocio): nombre de todos; contraseña de la asesora, no de quien es administrativo ni de uno mismo', async () => {
    await montar(['usuario:leer'], [COMPANERA, SUPERVISORA, ADMINISTRACION, DIRECCION, YO]);
    expect(conBoton('[data-cambiar-nombre]').length).toBe(5);
    expect(conBoton('[data-restablecer]')).toEqual(['Compañera Ruiz']);
  });

  it('con usuario:otorgar-admin y sin usuario:otorgar-owner: todos menos Dirección y uno mismo (la regla de casos-restablecer.ts)', async () => {
    await montar(['usuario:leer', 'usuario:otorgar-admin'], [COMPANERA, SUPERVISORA, ADMINISTRACION, DIRECCION, YO]);
    expect(conBoton('[data-restablecer]')).toEqual(['Compañera Ruiz', 'Supervisora Prueba', 'Administración Prueba']);
  });

  it('Dirección: a todos menos a sí misma; a una persona retirada, no', async () => {
    const retirada: UsuarioVista = { ...COMPANERA, id: 'u-8', nombreCompleto: 'Retirada Prueba', estado: 'retirado' };
    await montar(['usuario:leer', 'usuario:otorgar-admin', 'usuario:otorgar-owner'], [COMPANERA, ADMINISTRACION, DIRECCION, YO, retirada]);
    expect(conBoton('[data-restablecer]')).toEqual(['Compañera Ruiz', 'Administración Prueba', 'Dirección Prueba']);
  });

  it('QA #16: cada acción va en la misma columna en todas las filas, aunque a una persona le falten acciones', async () => {
    await montar(['usuario:leer'], [COMPANERA, ADMINISTRACION, YO]);
    const columnas = (selector: string) =>
      [...raiz().querySelectorAll<HTMLElement>(`[data-fila-usuario] ${selector}`)].map(boton => boton.style.gridColumnStart);
    expect(new Set(columnas('[data-cambiar-nombre]')).size).toBe(1);
    // «Restablecer contraseña» solo lo tiene la asesora, pero en su propia columna, después de «Cambiar el nombre».
    expect(Number(columnas('[data-restablecer]')[0])).toBeGreaterThan(Number(columnas('[data-cambiar-nombre]')[0]));
  });

  it('un rol de solo consulta (AUDITORÍA) ni sin Usuarios: no ve ninguno de los dos botones', async () => {
    await montar(['usuario:leer'], [COMPANERA], true);
    expect(raiz().querySelector('[data-cambiar-nombre]')).toBeNull();
    expect(raiz().querySelector('[data-restablecer]')).toBeNull();
  });

  it('«Restablecer contraseña» pide el enlace y lo muestra una sola vez en su diálogo', async () => {
    await montar(['usuario:leer'], [COMPANERA]);
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(undefined) } as never);
    raiz().querySelector<HTMLButtonElement>('[data-restablecer]')!.click();
    expect(generar).toHaveBeenCalledOnceWith('u-2');
    expect(abrir).toHaveBeenCalledTimes(1);
    const datos = (abrir.calls.mostRecent().args[1] as { data: { enlace: string; persona: string } }).data;
    expect(datos.enlace).toContain('/restablecer?token=');
    expect(datos.persona).toBe('Compañera Ruiz');
  });

  it('«Restablecer la verificación» solo a quien la tiene activa, con las reglas de la contraseña', async () => {
    const conMfa = (u: UsuarioVista): UsuarioVista => ({ ...u, segundoFactorActivo: true });
    const sinMfa: UsuarioVista = { ...COMPANERA, id: 'u-9', nombreCompleto: 'Sin Verificación', segundoFactorActivo: false };
    await montar(['usuario:leer'], [conMfa(COMPANERA), sinMfa, conMfa(SUPERVISORA), conMfa(DIRECCION), conMfa(YO)]);
    expect(conBoton('[data-restablecer-mfa]')).toEqual(['Compañera Ruiz']);
  });

  it('Dirección la restablece también a quien es administrativo; solo consulta, a nadie', async () => {
    const conMfa = (u: UsuarioVista): UsuarioVista => ({ ...u, segundoFactorActivo: true });
    await montar(['usuario:leer', 'usuario:otorgar-admin', 'usuario:otorgar-owner'], [conMfa(COMPANERA), conMfa(SUPERVISORA), conMfa(DIRECCION), conMfa(YO)]);
    expect(conBoton('[data-restablecer-mfa]')).toEqual(['Compañera Ruiz', 'Supervisora Prueba', 'Dirección Prueba']);
    TestBed.resetTestingModule();
    await montar(['usuario:leer'], [conMfa(COMPANERA)], true);
    expect(raiz().querySelector('[data-restablecer-mfa]')).toBeNull();
  });

  it('el botón abre el diálogo con la persona y, al terminar, avisa y recarga la lista', async () => {
    await montar(['usuario:leer'], [{ ...COMPANERA, segundoFactorActivo: true }]);
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(true) } as never);
    raiz().querySelector<HTMLButtonElement>('[data-restablecer-mfa]')!.click();
    expect(abrir).toHaveBeenCalledTimes(1);
    expect((abrir.calls.mostRecent().args[1] as { data: unknown }).data).toEqual({ usuarioId: 'u-2', persona: 'Compañera Ruiz' });
    expect(TestBed.inject(NotificadorService).exito).toHaveBeenCalled();
  });

  it('suspender o retirar pide confirmación en rojo con la persona; volver a «Activo» va directo', async () => {
    await montar(['usuario:leer', 'usuario:suspender'], [COMPANERA]);
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(false) } as never);
    fixture.componentInstance.cambiarEstado(COMPANERA, 'suspendido');
    expect(abrir).toHaveBeenCalledTimes(1);
    const datos = (abrir.calls.mostRecent().args[1] as { data: { destructivo: boolean; detalle: string; mensaje: string } }).data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.detalle).toContain('Compañera Ruiz');
    expect(datos.mensaje).toContain('se conservan');
    expect(actualizar).not.toHaveBeenCalled();

    abrir.and.returnValue({ afterClosed: () => of(true) } as never);
    fixture.componentInstance.cambiarEstado(COMPANERA, 'retirado');
    expect(actualizar).toHaveBeenCalledOnceWith('u-2', { estado: 'retirado' });

    fixture.componentInstance.cambiarEstado({ ...COMPANERA, estado: 'suspendido' }, 'activo');
    expect(abrir).toHaveBeenCalledTimes(2);
    expect(actualizar).toHaveBeenCalledWith('u-2', { estado: 'activo' });
  });

  it('«Cambiar el nombre» guarda solo el nombre; si no cambia, no llama al servidor', async () => {
    await montar(['usuario:leer'], [COMPANERA]);
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of('Compañera Ruiz Díaz') } as never);
    raiz().querySelector<HTMLButtonElement>('[data-cambiar-nombre]')!.click();
    expect(actualizar).toHaveBeenCalledOnceWith('u-2', { nombreCompleto: 'Compañera Ruiz Díaz' });
    abrir.and.returnValue({ afterClosed: () => of('Compañera Ruiz') } as never);
    raiz().querySelector<HTMLButtonElement>('[data-cambiar-nombre]')!.click();
    expect(actualizar).toHaveBeenCalledTimes(1);
  });
});

/**
 * Gestión del negocio crea, suspende y elimina a las personas de su negocio con
 * `usuario:gestionar-cuenta`. Los demás roles siguen sin esas acciones. Datos inventados.
 */
describe('UsuariosComponent · Gestión del negocio gestiona a su equipo', () => {
  let fixture: ComponentFixture<UsuariosComponent>;
  let eliminar: jasmine.Spy;

  const YO: UsuarioVista = { ...COMPANERA, id: 'u-1', nombreCompleto: 'Yo Misma', rolNegocio: 'ADMIN' };
  const SERVICIO: UsuarioVista = { ...COMPANERA, id: 'u-9', nombreCompleto: 'Integración', rolNegocio: 'SISTEMA' };

  async function montar(permisos: CodigoPermiso[], rol: 'user' | 'admin' = 'user', soloLectura = false): Promise<void> {
    eliminar = jasmine.createSpy('eliminar').and.returnValue(of({ eliminado: true }));
    await TestBed.configureTestingModule({
      imports: [UsuariosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: UsuariosService, useValue: { listar: () => of({ items: [COMPANERA, SERVICIO, YO] }), eliminar } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            soloLectura: () => soloLectura,
            usuario: () => ({ id: 'u-1', rol }),
            cuentaActiva: () => null,
            cuentaId: () => 'c-1',
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: RestablecerService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(UsuariosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function conBoton(selector: string): string[] {
    return [...raiz().querySelectorAll('[data-fila-usuario]')]
      .filter(fila => fila.querySelector(selector))
      .map(fila => fila.querySelector('th .recorte')?.textContent?.trim() ?? '');
  }

  it('ve «Nuevo usuario», «Cambiar estado», «Cambiar rol» y «Eliminar»; no sobre sí misma ni sobre una cuenta de servicio', async () => {
    await montar(['usuario:leer', 'usuario:gestionar-cuenta']);
    expect(raiz().querySelector('[data-nuevo-usuario]')).not.toBeNull();
    expect(conBoton('[data-cambiar-estado]')).toEqual(['Compañera Ruiz']);
    expect(conBoton('[data-eliminar]')).toEqual(['Compañera Ruiz']);
    expect(conBoton('[data-roles-negocio]')).toEqual(['Compañera Ruiz']);
  });

  it('«Eliminar» pide confirmación y solo borra si se confirma', async () => {
    await montar(['usuario:leer', 'usuario:gestionar-cuenta']);
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(false) } as never);
    raiz().querySelector<HTMLButtonElement>('[data-eliminar]')!.click();
    expect(abrir).toHaveBeenCalledTimes(1);
    const datos = (abrir.calls.mostRecent().args[1] as { data: { destructivo: boolean; palabra?: string; mensaje: string; avisos?: string[] } }).data;
    expect(datos.destructivo).toBeTrue();
    // Pide escribir una palabra y dice qué pasa con sus citas y qué se conserva.
    expect(datos.palabra).toBe('ELIMINAR');
    expect(datos.mensaje).toContain('se conserva');
    expect(datos.avisos?.join(' ')).toContain('citas por venir');
    expect(eliminar).not.toHaveBeenCalled();
    abrir.and.returnValue({ afterClosed: () => of(true) } as never);
    raiz().querySelector<HTMLButtonElement>('[data-eliminar]')!.click();
    expect(eliminar).toHaveBeenCalledOnceWith('u-2');
  });

  it('sin el permiso (otro rol con Usuarios) o de solo consulta: ni crear, ni suspender, ni eliminar', async () => {
    await montar(['usuario:leer']);
    expect(raiz().querySelector('[data-nuevo-usuario]')).toBeNull();
    expect(raiz().querySelector('[data-cambiar-estado]')).toBeNull();
    expect(raiz().querySelector('[data-eliminar]')).toBeNull();
    TestBed.resetTestingModule();
    await montar(['usuario:leer', 'usuario:gestionar-cuenta'], 'user', true);
    expect(raiz().querySelector('[data-nuevo-usuario]')).toBeNull();
    expect(raiz().querySelector('[data-eliminar]')).toBeNull();
  });

  it('el permiso del negocio no vale en una sesión de plataforma sin sus permisos propios', async () => {
    await montar(['usuario:leer', 'usuario:gestionar-cuenta'], 'admin');
    expect(raiz().querySelector('[data-nuevo-usuario]')).toBeNull();
    expect(raiz().querySelector('[data-eliminar]')).toBeNull();
  });
});
