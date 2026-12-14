import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CodigoPermiso, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { FormularioUsuarioComponent } from './formulario-usuario.component';

/**
 * Alta de usuario: una cuenta, un rol (del
 * ). Se elige un solo rol de la lista, sin casillas para sumar o
 * quitar permisos, y se guarda en la misma llamada que crea a la persona.
 */

const CREADA: UsuarioVista = {
  id: 'nuevo-1',
  nombreCompleto: 'Karen Asesora',
  email: 'karen@negocio.co',
  rol: 'user',
  cuentaId: 'c-1',
  estado: 'activo',
  permisos: [],
  rolNegocio: 'ASESOR',
};

/** Una sesión de Administración (plataforma `admin`): crea usuarios, no nombra administradores. */
const ADMINISTRACION: CodigoPermiso[] = ['usuario:crear', 'usuario:leer'];
/** Una sesión de Dirección: lo da todo. */
const DIRECCION: CodigoPermiso[] = ['usuario:crear', 'usuario:leer', 'usuario:otorgar-admin', 'usuario:otorgar-owner'];
/** una sesión de Gestión del negocio (rol de negocio ADMIN, plataforma `user`). */
const GESTION: CodigoPermiso[] = ['usuario:leer', 'usuario:gestionar-cuenta'];

describe('FormularioUsuarioComponent · una cuenta, un rol', () => {
  let fixture: ComponentFixture<FormularioUsuarioComponent>;
  let component: FormularioUsuarioComponent;
  let crear: jasmine.Spy;
  let cerrar: jasmine.Spy;

  async function montar(permisos: CodigoPermiso[], rol: 'owner' | 'admin' | 'user' = 'admin'): Promise<void> {
    crear = jasmine.createSpy('crear').and.returnValue(of(CREADA));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [FormularioUsuarioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: UsuariosService, useValue: { crear } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        {
          provide: SesionService,
          useValue: { puede: (permiso: CodigoPermiso) => permisos.includes(permiso), cuentaId: () => 'c-1', usuario: () => ({ id: 'u-1', rol }) },
        },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioUsuarioComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    component.formulario.patchValue({ nombreCompleto: 'Karen Asesora', email: 'karen@negocio.co', contrasena: 'una-clave-larga-12' });
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function opcion(codigo: string): HTMLInputElement | null {
    return raiz().querySelector<HTMLInputElement>(`[data-rol-cuenta="${codigo}"] input`);
  }

  function ofrecidos(): string[] {
    return [...raiz().querySelectorAll('[data-rol-cuenta]')].map(tarjeta => tarjeta.getAttribute('data-rol-cuenta') ?? '');
  }

  it('no hay ninguna casilla: el rol se elige con botones de opción de un mismo grupo', async () => {
    await montar(DIRECCION);
    expect(raiz().querySelectorAll('input[type="checkbox"]').length).toBe(0);
    const radios = [...raiz().querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.length).toBe(10);
    expect(new Set(radios.map(radio => radio.name)).size).toBe(1);
    expect(raiz().querySelector('[data-rol-plataforma]')).toBeNull();
  });

  it('Dirección ve la lista completa, con nombres claros y sin dos «Administración»', async () => {
    await montar(DIRECCION);
    expect(ofrecidos()).toEqual(['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']);
    const nombres = [...raiz().querySelectorAll('.rol__nombre')].map(nombre => nombre.textContent?.trim());
    expect(nombres.filter(nombre => nombre === 'Administración').length).toBe(1);
    expect(nombres).toContain('Gestión del negocio');
    expect(raiz().querySelector('[data-solo-direccion]')).toBeNull();
  });

  it('Administración no ve Dirección, Administración ni los roles administrativos del equipo, y se le dice', async () => {
    await montar(ADMINISTRACION);
    expect(ofrecidos()).toEqual(['ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'IA']);
    expect(raiz().querySelector('[data-solo-direccion]')).not.toBeNull();
  });

  it('cada rol dice en solo lectura qué módulos y acciones trae', async () => {
    await montar(DIRECCION);
    const ia = raiz().querySelector('[data-rol-cuenta="IA"]');
    expect(ia?.querySelector('[data-modulos]')?.textContent?.trim()).toBe('Módulos: Inteligencia artificial');
    expect(ia?.querySelector('[data-acciones]')).toBeNull();
    const gestion = raiz().querySelector('[data-rol-cuenta="ADMIN"]');
    expect(gestion?.querySelector('[data-modulos]')?.textContent?.trim()).toBe('Módulos: todos menos Cuentas');
    expect(gestion?.querySelector('[data-acciones]')?.textContent).toContain('Borrar leads');
  });

  it('envía un solo rol en la misma llamada que crea a la persona', async () => {
    await montar(ADMINISTRACION);
    opcion('ASESOR')?.click();
    opcion('RECEPCION')?.click();
    component.guardar();
    expect(crear).toHaveBeenCalledOnceWith({
      nombreCompleto: 'Karen Asesora',
      email: 'karen@negocio.co',
      contrasena: 'una-clave-larga-12',
      rol: 'user',
      cuentaId: 'c-1',
      roles: ['RECEPCION'],
    });
    expect(cerrar).toHaveBeenCalledWith(CREADA);
  });

  it('Administración se crea sin cuenta y sin rol de negocio', async () => {
    await montar(DIRECCION);
    opcion('admin')?.click();
    component.guardar();
    expect(crear).toHaveBeenCalledOnceWith(jasmine.objectContaining({ rol: 'admin', cuentaId: null, roles: [] }));
  });

  it('sin rol elegido no crea y lo dice', async () => {
    await montar(ADMINISTRACION);
    component.guardar();
    fixture.detectChanges();
    expect(crear).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-rol-error]')).not.toBeNull();
  });

  it('si el servidor rechaza el rol, el aviso queda en el grupo del rol', async () => {
    await montar(ADMINISTRACION);
    crear.and.returnValue(
      throwError(() => ({ codigo: 'validacion', mensaje: 'Revisa el usuario.', detalles: [{ campo: 'roles', mensaje: 'Una cuenta lleva un solo rol.' }] })),
    );
    opcion('ASESOR')?.click();
    component.guardar();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-rol-error]')?.textContent?.trim()).toBe('Una cuenta lleva un solo rol.');
    expect(cerrar).not.toHaveBeenCalled();
  });

  // ── Rediseño ────────────────────────────────────────────

  it('cada campo lleva su etiqueta visible unida al control', async () => {
    await montar(ADMINISTRACION);
    for (const id of ['usuario-nombre', 'usuario-correo', 'usuario-contrasena']) {
      expect(raiz().querySelector(`label[for="${id}"]`)).withContext(id).not.toBeNull();
      expect(raiz().querySelector(`#${id}`)).withContext(id).not.toBeNull();
    }
  });

  it('un campo vacío no marca error hasta intentar crear', async () => {
    await montar(ADMINISTRACION);
    component.formulario.reset();
    component.formulario.markAllAsTouched();
    fixture.detectChanges();
    expect(raiz().querySelectorAll('.campo__error').length).toBe(0);
    expect(raiz().querySelector('[data-rol-error]')).toBeNull();
    component.guardar();
    fixture.detectChanges();
    expect(crear).not.toHaveBeenCalled();
    // Nombre y correo: la contraseña temporal se genera sola y no se escribe.
    expect(raiz().querySelectorAll('.campo__error').length).toBe(2);
  });

  it('la contraseña temporal sale sola, es de solo lectura y «Generar otra» la cambia', async () => {
    await montar(ADMINISTRACION);
    const campo = raiz().querySelector<HTMLInputElement>('#usuario-contrasena');
    expect(campo?.readOnly).toBeTrue();
    component.formulario.patchValue({ contrasena: '' });
    raiz().querySelector<HTMLButtonElement>('[data-generar]')?.click();
    fixture.detectChanges();
    expect(component.formulario.controls.contrasena.value.length).toBe(16);
  });

  it('QA #17: la contraseña sale oculta y el ojo la muestra y la vuelve a ocultar', async () => {
    await montar(ADMINISTRACION);
    const campo = () => raiz().querySelector<HTMLInputElement>('#usuario-contrasena')!;
    expect(campo().type).toBe('password');
    raiz().querySelector<HTMLButtonElement>('[data-ver-clave]')!.click();
    fixture.detectChanges();
    expect(campo().type).toBe('text');
    raiz().querySelector<HTMLButtonElement>('[data-ver-clave]')!.click();
    fixture.detectChanges();
    expect(campo().type).toBe('password');
  });

  it('«Crear usuario» lleva el icono dentro de la envoltura que lo alinea con el texto', async () => {
    await montar(ADMINISTRACION);
    expect(raiz().querySelector('[data-crear] .boton app-icono')).not.toBeNull();
  });

  // ──: Gestión del negocio crea a su equipo ──────────

  it('Gestión del negocio ve solo los roles del negocio, todos (también Gestión, Supervisión y Auditoría), y se le dice', async () => {
    await montar(GESTION, 'user');
    expect(ofrecidos()).toEqual(['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']);
    expect(raiz().querySelector('[data-solo-negocio]')).not.toBeNull();
    expect(raiz().querySelector('[data-solo-direccion]')).toBeNull();
  });

  it('el rol lleva su ayuda (?) al lado del texto, fuera de la leyenda', async () => {
    await montar(GESTION, 'user');
    expect(raiz().querySelector('[data-grupo-rol] [data-ayuda-rol]')).not.toBeNull();
    expect(raiz().querySelector('[data-grupo-rol] legend [data-ayuda-rol]')).toBeNull();
  });

  it('Gestión del negocio crea en su cuenta, con el rol elegido', async () => {
    await montar(GESTION, 'user');
    opcion('SUPERVISOR')?.click();
    component.guardar();
    expect(crear).toHaveBeenCalledOnceWith(jasmine.objectContaining({ rol: 'user', cuentaId: 'c-1', roles: ['SUPERVISOR'] }));
  });

  it('el permiso del negocio no da roles administrativos en una sesión de plataforma', async () => {
    await montar([...ADMINISTRACION, 'usuario:gestionar-cuenta'], 'admin');
    expect(ofrecidos()).toEqual(['ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'IA']);
  });
});
