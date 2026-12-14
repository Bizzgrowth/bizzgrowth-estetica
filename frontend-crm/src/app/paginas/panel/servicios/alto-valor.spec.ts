import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CodigoPermiso, ServicioVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PreciosService } from '../../../core/shared/services/precios.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { FormularioServicioComponent, type DatosServicio } from './formulario-servicio.component';

/**
 * «Servicio de alto valor» en la ficha del servicio: la casilla con su (?), la pista «Propuesto: por
 * confirmar por el negocio», que viaja aparte (`PATCH …/alto-valor`) solo cuando cambia o era la propuesta, y que sin
 * administrar no se puede tocar (la API da 403: `backend/test/alto-valor.test.ts`). Datos inventados.
 */

const SERVICIO: ServicioVista = {
  id: 'p-1',
  codigo: 'PREMIUM',
  nombre: 'Servicio especial [EJEMPLO]',
  categoria: 'Servicios especiales',
  descripcionPublica: 'Retira la grasa bajo el mentón.',
  requiereAsesoria: true,
  activo: true,
  precioReferenciaCop: 0,
  altoValor: true,
  altoValorPropuesto: true,
};

const fichaVacia = {
  sinonimos: [],
  paraQuien: null,
  sesiones: null,
  duracionServicio: null,
  recuperacionCuidados: null,
  resultados: null,
  duracionEfecto: null,
  contraindicaciones: null,
  ademas: null,
  precioDecible: false,
  codigosCatalogo: [],
  porConfirmar: [],
  pendientesNegocio: [],
  fuentes: {},
  servicioId: 'p-1',
  version: 1,
  origen: 'panel' as const,
  actualizadoPor: null,
  actualizadoEn: null,
};

describe('FormularioServicioComponent · alto valor', () => {
  let fixture: ComponentFixture<FormularioServicioComponent>;
  let marcar: jasmine.Spy;

  async function montar(datos: Partial<DatosServicio>, permisos: CodigoPermiso[] = ['servicio:administrar']): Promise<void> {
    marcar = jasmine.createSpy('marcarAltoValor').and.returnValue(of(SERVICIO));
    await TestBed.configureTestingModule({
      imports: [FormularioServicioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: MAT_DIALOG_DATA, useValue: { servicio: SERVICIO, editable: true, verPrecios: false, ...datos } },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
        {
          provide: ServiciosService,
          useValue: {
            actualizar: jasmine.createSpy('actualizar').and.returnValue(of(SERVICIO)),
            guardarFicha: jasmine.createSpy('guardarFicha').and.returnValue(of({})),
            profesionales: () => of({ servicioId: 'p-1', servicio: SERVICIO.nombre, profesionales: [] }),
            verFicha: () => of(fichaVacia),
            marcarAltoValor: marcar,
          },
        },
        { provide: PreciosService, useValue: { listar: () => of({ items: [], hoy: '2026-11-22' }) } },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioServicioComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('la casilla lleva su ayuda y la pista de propuesta; guardar confirma la propuesta', async () => {
    await montar({});
    const casilla = raiz().querySelector('[data-alto-valor]')!;
    expect(casilla.parentElement!.querySelector('app-ayuda')).not.toBeNull();
    expect(raiz().querySelector('[data-alto-valor-propuesto]')!.textContent).toContain('Propuesto: por confirmar por el negocio');
    fixture.componentInstance.guardar();
    expect(marcar).toHaveBeenCalledOnceWith('p-1', true);
  });

  it('si ya lo confirmó el negocio y no cambia, no viaja; si cambia, sí', async () => {
    await montar({ servicio: { ...SERVICIO, altoValorPropuesto: false } });
    expect(raiz().querySelector('[data-alto-valor-propuesto]')).toBeNull();
    fixture.componentInstance.guardar();
    expect(marcar).not.toHaveBeenCalled();
    fixture.componentInstance.formulario.controls.altoValor.setValue(false);
    fixture.componentInstance.guardar();
    expect(marcar).toHaveBeenCalledOnceWith('p-1', false);
  });

  it('sin administrar Servicios, la casilla se ve pero no se puede cambiar', async () => {
    await montar({ editable: false }, []);
    expect(fixture.componentInstance.formulario.controls.altoValor.disabled).toBeTrue();
  });
});
