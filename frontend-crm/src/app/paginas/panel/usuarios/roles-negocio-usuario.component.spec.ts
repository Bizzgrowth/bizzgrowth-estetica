import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CodigoPermiso, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { UsuariosService } from '../../../core/shared/services/usuarios.service';
import { RolesNegocioUsuarioComponent } from './roles-negocio-usuario.component';

/**
 * Cambiar el rol de una persona del equipo: una cuenta, un rol. Se
 * elige uno, sustituye al anterior y se envía solo ese.
 */

const USUARIA: UsuarioVista = {
  id: 'u-1',
  nombreCompleto: 'Valentina Ríos',
  email: 'v@negocio.co',
  rol: 'user',
  cuentaId: 'c-1',
  estado: 'activo',
  permisos: [],
};

const ADMINISTRACION: CodigoPermiso[] = ['usuario:leer', 'usuario:crear'];
const DIRECCION: CodigoPermiso[] = ['usuario:leer', 'usuario:crear', 'usuario:otorgar-admin', 'usuario:otorgar-owner'];

describe('RolesNegocioUsuarioComponent · una cuenta, un rol', () => {
  let fixture: ComponentFixture<RolesNegocioUsuarioComponent>;
  let asignarRol: jasmine.Spy;
  let cerrar: jasmine.Spy;

  async function montar(actuales: string[], permisos: CodigoPermiso[], rol: 'owner' | 'admin' | 'user' = 'admin'): Promise<void> {
    asignarRol = jasmine.createSpy('asignarRol').and.callFake((_id: string, codigo: string) => of({ roles: [codigo] }));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [RolesNegocioUsuarioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: UsuariosService, useValue: { rolesDe: () => of({ roles: actuales }), asignarRol } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: SesionService, useValue: { puede: (permiso: CodigoPermiso) => permisos.includes(permiso), usuario: () => ({ id: 'yo', rol }) } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { usuario: USUARIA } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RolesNegocioUsuarioComponent);
    fixture.detectChanges();
    await fixture.whenStable();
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

  function guardar(): HTMLButtonElement {
    const boton = raiz().querySelector<HTMLButtonElement>('[data-guardar]');
    if (!boton) throw new Error('no está el botón de guardar');
    return boton;
  }

  it('no hay casillas; marca su rol actual y ofrece solo los del equipo que esta sesión puede dar', async () => {
    await montar(['RECEPCION'], ADMINISTRACION);
    expect(raiz().querySelectorAll('input[type="checkbox"]').length).toBe(0);
    expect(opcion('RECEPCION')?.checked).toBeTrue();
    expect(ofrecidos()).toEqual(['ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'IA']);
    expect(guardar().disabled).withContext('sin cambios no hay nada que guardar').toBeTrue();
  });

  it('Dirección también ofrece los roles administrativos del equipo, pero no Dirección ni Administración', async () => {
    await montar(['ASESOR'], DIRECCION);
    expect(ofrecidos()).toEqual(['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']);
  });

  it('cambiar el rol envía solo el elegido, que sustituye al anterior', async () => {
    await montar(['RECEPCION'], ADMINISTRACION);
    opcion('ASESOR')?.click();
    fixture.detectChanges();
    guardar().click();
    expect(asignarRol).toHaveBeenCalledOnceWith('u-1', 'ASESOR');
    expect(cerrar).toHaveBeenCalledWith(['ASESOR']);
  });

  it('un rol que esta sesión no puede quitar se ve, pero no se cambia', async () => {
    await montar(['SUPERVISOR'], ADMINISTRACION);
    expect(ofrecidos()).toEqual(['SUPERVISOR']);
    expect(opcion('SUPERVISOR')?.disabled).toBeTrue();
    expect(raiz().querySelector('[data-solo-direccion]')).not.toBeNull();
    expect(guardar().disabled).toBeTrue();
  });

  it('Gestión del negocio cambia también un rol administrativo de su equipo y ofrece todos los del negocio', async () => {
    await montar(['SUPERVISOR'], ['usuario:leer', 'usuario:gestionar-cuenta'], 'user');
    expect(ofrecidos()).toEqual(['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']);
    expect(raiz().querySelector('[data-solo-direccion]')).toBeNull();
    opcion('ASESOR')?.click();
    fixture.detectChanges();
    guardar().click();
    expect(asignarRol).toHaveBeenCalledOnceWith('u-1', 'ASESOR');
  });

  it('quien no tiene un rol de la lista no tiene ninguno marcado y debe elegir uno', async () => {
    await montar([], ADMINISTRACION);
    expect(raiz().querySelectorAll('input[type="radio"]:checked').length).toBe(0);
    expect(guardar().disabled).toBeTrue();
    opcion('IA')?.click();
    fixture.detectChanges();
    expect(guardar().disabled).toBeFalse();
  });
});
