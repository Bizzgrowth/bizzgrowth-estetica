import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CodigoPermiso, CuentaVista } from '@bizzgrowth-crm/contratos';
import { CuentasService } from '../../../core/shared/services/cuentas.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { CuentasComponent } from './cuentas.component';

/**
 * Negocios (rediseño): mismo tratamiento de botón y tabla que
 * Equipo y Servicios. La columna de acciones mide lo que caben sus
 * botones con los permisos de la sesión.
 */

const EN_USO: CuentaVista = {
  id: 'c-1',
  nombre: 'Sede Norte',
  zonaHoraria: 'America/Bogota',
  estado: 'activa',
  ciudad: 'Cali',
  departamento: 'Valle del Cauca',
  telefono: '+57 2 555 0000',
};

const OTRA: CuentaVista = { id: 'c-2', nombre: 'Sede Sur', zonaHoraria: 'America/Bogota', estado: 'activa' };

const ARCHIVADA: CuentaVista = {
  id: 'c-3',
  nombre: 'Sede Vieja',
  zonaHoraria: 'America/Bogota',
  estado: 'archivada',
  ciudad: 'Bogotá D.C.',
  departamento: 'Bogotá D.C.',
};

const TODOS: CodigoPermiso[] = ['cuenta:crear', 'cuenta:editar', 'cuenta:archivar', 'cuenta:eliminar'];

describe('CuentasComponent', () => {
  let fixture: ComponentFixture<CuentasComponent>;

  async function montar(permisos: CodigoPermiso[], items: CuentaVista[] = [EN_USO, OTRA, ARCHIVADA]): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [CuentasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: CuentasService, useValue: { listar: () => of({ items }) } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            usuario: () => ({ id: 'u-1' }),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            cuentaActiva: () => null,
            cuentaId: () => 'c-1',
            fijarCuenta: jasmine.createSpy('fijarCuenta'),
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CuentasComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function fila(nombre: string): HTMLElement {
    const encontrada = [...raiz().querySelectorAll<HTMLElement>('[data-fila-negocio]')].find(f =>
      f.querySelector('th')?.textContent?.includes(nombre),
    );
    if (!encontrada) throw new Error(`no está la fila ${nombre}`);
    return encontrada;
  }

  it('el botón de alta lleva el + dentro de la envoltura que lo alinea con el texto', async () => {
    await montar(TODOS);
    expect(raiz().querySelector('[data-nuevo-negocio] .boton app-icono')).not.toBeNull();
  });

  it('sin cuenta:crear no muestra el botón de alta', async () => {
    await montar(['cuenta:editar']);
    expect(raiz().querySelector('[data-nuevo-negocio]')).toBeNull();
  });

  function botones(): string | undefined {
    return raiz().querySelector<HTMLTableElement>('.tabla--negocios')?.style.getPropertyValue('--botones');
  }

  it('con todos los permisos, la columna de acciones reserva tres botones de icono', async () => {
    await montar(TODOS);
    expect(botones()).toBe('3');
  });

  it('solo con cuenta:editar, la columna de acciones reserva uno', async () => {
    await montar(['cuenta:editar']);
    expect(botones()).toBe('1');
  });

  it('el negocio en uso lleva la insignia y no ofrece «Trabajar aquí»', async () => {
    await montar(TODOS);
    const enUso = fila('Sede Norte');
    expect(enUso.querySelector('.negocio__en-uso')).not.toBeNull();
    expect(enUso.querySelector('[data-trabajar-aqui]')).toBeNull();
    expect(fila('Sede Sur').querySelector('[data-trabajar-aqui]')).not.toBeNull();
  });

  it('una archivada ofrece «Reactivar» primero y no el icono de archivar', async () => {
    await montar(TODOS);
    const acciones = fila('Sede Vieja').querySelector('.acciones');
    expect(acciones?.querySelector('[data-archivar]')).toBeNull();
    expect(acciones?.firstElementChild?.hasAttribute('data-reactivar')).toBeTrue();
  });

  it('muestra la ubicación sin repetir el departamento y marca lo que falta', async () => {
    await montar(TODOS);
    expect(fila('Sede Norte').querySelector('.celda-ubicacion')?.textContent?.trim()).toBe('Cali, Valle del Cauca');
    expect(fila('Sede Vieja').querySelector('.celda-ubicacion')?.textContent?.trim()).toBe('Bogotá D.C.');
    expect(fila('Sede Sur').querySelector('.celda-telefono .sin-dato')).not.toBeNull();
  });

  it('el nombre largo se recorta con su valor completo en el title', async () => {
    await montar(TODOS);
    expect(fila('Sede Norte').querySelector('.celda-nombre .recorte')?.getAttribute('title')).toBe('Sede Norte');
  });

  it('una sola institución (sin crear, archivar ni eliminar en la sesión): solo editar, y la descripción lo dice', async () => {
    await montar(['cuenta:leer', 'cuenta:editar'], [EN_USO]);
    expect(raiz().querySelector('[data-nuevo-negocio]')).toBeNull();
    expect(fila('Sede Norte').querySelector('[data-archivar]')).toBeNull();
    expect(botones()).toBe('1');
    expect(raiz().textContent).toContain('CUENTAS.DESCRIPCION_UNA');
  });

  it('control, varias instituciones: con crear la descripción es la de elegir sobre cuál se trabaja', async () => {
    await montar(TODOS);
    expect(raiz().textContent).not.toContain('CUENTAS.DESCRIPCION_UNA');
    expect(raiz().textContent).toContain('CUENTAS.DESCRIPCION');
  });
});
