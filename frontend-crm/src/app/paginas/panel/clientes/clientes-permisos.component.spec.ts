import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import { MATRIZ_ROLES, ROLES_NEGOCIO, esRolSoloLectura, type CodigoPermiso, type CodigoRolNegocio } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { ClientesComponent } from './clientes.component';

/**
 * «Cargar clientes» (el Excel del negocio) solo para Gestión del negocio (ADMIN), y el panel
 * esconde exactamente lo que la API rechaza con 403. La regla es la misma que comprueba
 * `backend/test/permisos-front-back.test.ts` contra la guardia real: el permiso `cliente:eliminar` de la matriz
 * (`MATRIZ_ROLES`, la que siembran las migraciones) y que el rol no sea de solo lectura. Aquí, cada rol de negocio con
 * los permisos que le da esa matriz: el botón sale si y solo si la API lo dejaría pasar.
 */
function apiDejaCargar(rol: CodigoRolNegocio): boolean {
  return MATRIZ_ROLES[rol]['cliente:eliminar'] !== undefined && !esRolSoloLectura(rol);
}

describe('ClientesComponent ·  quién ve «Cargar clientes»', () => {
  async function montar(permisos: CodigoPermiso[], soloLectura: boolean): Promise<HTMLElement> {
    TestBed.resetTestingModule();
    const sincronizacion = { configurado: true, disponible: true, ultimaSincronizacion: null, version: 1, conversaciones: 0, bandejas: [], error: null, cuentaChatwoot: null };
    await TestBed.configureTestingModule({
      imports: [ClientesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ClientesService, useValue: { listar: () => of({ items: [], siguienteCursor: null }), eliminar: jasmine.createSpy('eliminar') } },
        { provide: WhatsappService, useValue: { resumenesClientes: () => of({ items: [], sincronizacion }), cambios: () => new Subject<number>().asObservable() } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            soloLectura: () => soloLectura,
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ClientesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('solo Gestión del negocio (ADMIN) puede cargar según la matriz', () => {
    expect(ROLES_NEGOCIO.filter(apiDejaCargar)).toEqual(['ADMIN']);
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: el botón sale si y solo si la API lo deja cargar (${apiDejaCargar(rol) ? 'sí' : 'no'})`, async () => {
      const permisos = Object.keys(MATRIZ_ROLES[rol]) as CodigoPermiso[];
      // Sin `cliente:leer` no se entra a Clientes (la ruta lo exige); se monta igual para ver el botón.
      const raiz = await montar(permisos, esRolSoloLectura(rol));
      const boton = raiz.querySelector('[data-accion="cargar-clientes"]');
      expect(boton !== null).withContext(rol).toBe(apiDejaCargar(rol));
    });
  }
});
