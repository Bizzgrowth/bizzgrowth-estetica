import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { OpcionesSegmentacion, SegmentoCampanaVista, VistaPreviaSegmento } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';
import { SegmentoCampanaComponent } from './segmento-campana.component';

/**
 * el conteo y la muestra se ven antes de guardar, con lo que queda
 * fuera por motivo aparte; la selección manual manda los leads elegidos.
 */

const OPCIONES: OpcionesSegmentacion = {
  temperaturas: ['frio', 'tibio', 'caliente'],
  origenes: ['meta_ads'],
  servicios: [],
  categorias: ['premium'],
  pipelines: [],
  etiquetas: [],
  etiquetasDisponibles: false,
};

const VISTA: VistaPreviaSegmento = {
  total: 3,
  destinatarios: 1,
  excluidos: 2,
  porMotivo: [
    { clave: 'sinConsentimiento', motivo: 'Sin consentimiento aceptado en WhatsApp.', total: 1 },
    { clave: 'cliente', motivo: 'El lead ya es cliente.', total: 1 },
  ],
  muestra: [{ tipo: 'lead', id: 'l-1', nombre: 'Marta', temperatura: 'tibio', etapa: null, excluida: false, motivos: [] }],
  avisos: [],
};

describe('SegmentoCampanaComponent · conteo y muestra antes de guardar', () => {
  let fixture: ComponentFixture<SegmentoCampanaComponent>;
  // Espías sueltos (regla unbound-method del linter).
  let vistaPrevia: jasmine.Spy;
  let guardarSegmento: jasmine.Spy;

  beforeEach(async () => {
    vistaPrevia = jasmine.createSpy('vistaPrevia').and.returnValue(of(VISTA));
    guardarSegmento = jasmine.createSpy('guardarSegmento').and.returnValue(of({ id: 's-1' } as unknown as SegmentoCampanaVista));
    const leads = () =>
      of({
        items: [
          { id: 'l-1', nombre: 'Marta Ríos', temperatura: 'tibio', origen: 'meta_ads', creadoEn: '2026-10-20T00:00:00.000Z', convertido: false },
          { id: 'l-2', nombre: 'Lina Paz', temperatura: null, origen: 'web', creadoEn: '2026-10-20T00:00:00.000Z', convertido: true },
        ],
        limite: 300,
      });
    const servicio = { opciones: () => of(OPCIONES), leads, vistaPrevia, guardarSegmento };
    await TestBed.configureTestingModule({
      imports: [SegmentoCampanaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: SegmentacionCampanasService, useValue: servicio },
        { provide: MatDialogRef, useValue: jasmine.createSpyObj('MatDialogRef', ['close']) },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SegmentoCampanaComponent);
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  const pulsar = (selector: string) => {
    const nodo = raiz().querySelector<HTMLElement>(selector)!;
    if (nodo instanceof HTMLInputElement) nodo.dispatchEvent(new Event('change'));
    else nodo.click();
    fixture.detectChanges();
  };

  it('por filtros: pide la muestra con la definición y enseña destinatarios y excluidos por motivo', () => {
    pulsar('[data-prueba="temperatura-tibio"]');
    pulsar('[data-prueba="ver-muestra"]');
    expect(vistaPrevia).toHaveBeenCalledOnceWith({ definicion: { modo: 'filtros', filtros: { temperaturas: ['tibio'] } } });
    expect(raiz().querySelector('[data-prueba="destinatarios"]')?.textContent?.trim()).toBe('1');
    expect(raiz().querySelector('[data-prueba="excluidos"]')?.textContent?.trim()).toBe('2');
    expect(raiz().querySelector('[data-prueba="motivo-cliente"]')?.textContent).toContain('Ya es cliente');
  });

  it('sin etiquetas leídas de Chatwoot, lo dice en vez de ofrecer un filtro vacío', () => {
    expect(raiz().querySelector('[data-prueba="sin-etiquetas"]')).not.toBeNull();
  });

  it('a mano: guarda los leads elegidos (también uno que ya es cliente: lo excluye el servidor)', () => {
    pulsar('[data-prueba="modo-manual"]');
    pulsar('[data-prueba="lead-l-1"]');
    pulsar('[data-prueba="lead-l-2"]');
    const nombre = raiz().querySelector<HTMLInputElement>('[data-prueba="nombre"]')!;
    nombre.value = 'Tres leads de prueba';
    nombre.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fixture.componentInstance.guardar();
    expect(guardarSegmento).toHaveBeenCalledOnceWith({
      nombre: 'Tres leads de prueba',
      descripcion: null,
      definicion: { modo: 'manual', leadIds: ['l-1', 'l-2'] },
    });
  });
});
