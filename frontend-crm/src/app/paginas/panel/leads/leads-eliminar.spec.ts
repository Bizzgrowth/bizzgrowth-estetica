import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import type { CodigoPermiso, ConsultaLeads, LeadConConversacion } from '@bizzgrowth-crm/contratos';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { paginaLeadsSimulada } from './api-leads-simulada';
import { LeadsComponent } from './leads.component';

/**
 * Requerimiento 15 del negocio: «Una asesora crea y atiende un lead, pero no puede eliminarlo; un
 * administrador sí dispone de esa acción». El botón de eliminar solo se pinta con `lead:eliminar` (que desde
 * tienen la plataforma admin/owner y el rol de negocio ADMIN, no el personal); crear sigue con `lead:crear`.
 */

const LEAD: LeadConConversacion = {
  id: 'l-1',
  nombre: 'Cliente [EJEMPLO]',
  telefono: '+573000000000',
  canal: 'whatsapp',
  estado: 'nuevo',
  clienteId: null,
  notas: null,
  utmOrigen: 'organico',
  utmCampana: null,
  asignadoA: null,
  servicioInteresId: null,
  creadoEn: '2026-11-07T12:00:00.000Z',
  conversacion: null,
  pipeline: null,
};

describe('LeadsComponent · eliminar solo con lead:eliminar', () => {
  let fixture: ComponentFixture<LeadsComponent>;

  async function montar(permisos: CodigoPermiso[]): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [LeadsComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: WhatsappService,
          useValue: {
            // la página la corta el servidor; aquí, la misma función que usa el backend.
            paginaLeads: (consulta: ConsultaLeads) => of(paginaLeadsSimulada([LEAD], consulta, false)),
            cambios: () => NEVER,
          },
        },
        { provide: LeadsService, useValue: { eliminar: jasmine.createSpy('eliminar') } },
        // `usuario`, `cuentaActiva` y `cuentaId` los lee la caché de datos (va por usuario y cuenta).
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LeadsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  // Desde el rediseño en tarjetas cada tarjeta lleva sus acciones
  // marcadas con data-accion, y el nombre accesible incluye el nombre del lead
  // («Eliminar Cliente [EJEMPLO]»), para que no haya diez botones «Eliminar» iguales.
  const tarjeta = () => raiz().querySelector('[data-tarjeta-lead]');
  const botonEliminar = () => tarjeta()?.querySelector('button[data-accion="eliminar"]') ?? null;

  it('una asesora (crear, editar y convertir, sin lead:eliminar) ve el lead pero no el botón de eliminar', async () => {
    await montar(['lead:leer']);
    expect(tarjeta()?.textContent).toContain('Cliente [EJEMPLO]');
    expect(fixture.componentInstance.puedeCrear).toBeTrue();
    expect(botonEliminar()).toBeNull();
    // Convertir sí lo tiene: el permiso que falta es solo el de eliminar.
    expect(tarjeta()?.querySelector('button[data-accion="convertir"]')).not.toBeNull();
  });

  // con todas las acciones («Ver ficha», la asesora, «Convertir» y la papelera), en una tarjeta
  // angosta (celular o dos columnas en 768 px) los botones se salían por la derecha de la tarjeta y se pisaban.
  it('en una tarjeta angosta las acciones bajan de línea sin salirse de la tarjeta', async () => {
    await montar(['lead:leer', 'lead:eliminar']);
    raiz().style.display = 'block';
    raiz().style.width = '300px';
    fixture.detectChanges();
    const caja = tarjeta()!.getBoundingClientRect();
    const botones = Array.from(tarjeta()!.querySelectorAll<HTMLElement>('footer button'));
    expect(botones.length).toBe(4);
    for (const b of botones) {
      const r = b.getBoundingClientRect();
      expect(r.left).withContext(b.dataset.accion ?? '').toBeGreaterThanOrEqual(caja.left - 0.5);
      expect(r.right).withContext(b.dataset.accion ?? '').toBeLessThanOrEqual(caja.right + 0.5);
    }
  });

  it('un administrador (con lead:eliminar) sí tiene el botón', async () => {
    await montar(['lead:leer', 'lead:eliminar']);
    expect(botonEliminar()).not.toBeNull();
    expect(botonEliminar()?.getAttribute('aria-label')).toBe('APP.ELIMINAR Cliente [EJEMPLO]');
  });
});
