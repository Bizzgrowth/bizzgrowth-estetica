import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { ProtocoloEdicion, ProtocoloVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { EditarProtocoloComponent, type DatosEditarProtocolo } from './editar-protocolo.component';
import { elegirOpcion, valorDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * «Editar protocolo»: el negocio cambia los pasos, el
 * servicio que lo abre y la confirmación, sin código. Si cambian los
 * pasos se avisa que nace una versión nueva. Datos inventados ([EJEMPLO]).
 */

const CONSULTORIA: ProtocoloVista = {
  id: 'p-consultoria',
  codigo: 'consultoria',
  nombre: 'Consultoría estratégica',
  descripcion: 'Control a los 21 días y aviso desde el mes 4.',
  version: 1,
  confirmadoPorNegocio: false,
  fuente: '',
  servicioId: 'proc-consultoria',
  servicioNombre: 'Consultoría estratégica',
  hitos: [
    { id: 'h1', orden: 1, nombre: 'Seguimiento día 1', tipo: 'seguimiento', diasDesdeServicio: 1, ventanaDias: 0, pideFoto: true, guiaMensaje: 'Preguntar cómo sigue.' },
    { id: 'h2', orden: 2, nombre: 'Control de reinyección (21 días)', tipo: 'control', diasDesdeServicio: 21, ventanaDias: 2, pideFoto: false, guiaMensaje: '' },
  ],
};

describe('EditarProtocoloComponent', () => {
  let fixture: ComponentFixture<EditarProtocoloComponent>;
  let servicio: { guardar: jasmine.Spy };
  let cerrar: jasmine.Spy;

  beforeEach(async () => {
    servicio = { guardar: jasmine.createSpy('guardar').and.callFake((_id: string, e: ProtocoloEdicion) => of({ ...CONSULTORIA, version: 2, nombre: e.nombre })) };
    cerrar = jasmine.createSpy('close');
    const datos: DatosEditarProtocolo = {
      protocolo: CONSULTORIA,
      servicios: [
        { id: 'proc-consultoria', nombre: 'Consultoría estratégica' },
        { id: 'proc-laser', nombre: 'Láser [EJEMPLO]' },
      ],
    };
    await TestBed.configureTestingModule({
      imports: [EditarProtocoloComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: ProtocolosService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
        { provide: MAT_DIALOG_DATA, useValue: datos },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EditarProtocoloComponent);
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('muestra cada paso con su día y el servicio que lo abre', () => {
    expect(raiz().querySelectorAll('[data-prueba="paso"]').length).toBe(2);
    const dias = Array.from(raiz().querySelectorAll<HTMLInputElement>('[data-prueba="dias"]')).map(i => i.value);
    expect(dias).toEqual(['1', '21']);
    expect(valorDelSelector(raiz(), '[data-prueba="servicio"]')).toBe('proc-consultoria');
    expect(raiz().querySelector('[data-prueba="aviso-version"]')).toBeNull();
  });

  it('al cambiar los pasos avisa que nace la versión 2 y lo ya iniciado no se mueve', () => {
    const dias = raiz().querySelectorAll<HTMLInputElement>('[data-prueba="dias"]')[1];
    dias.value = '20';
    dias.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="aviso-version"]')?.textContent).toContain('versión 2');
  });

  it('guarda con los pasos, sin servicio si se elige «Ninguno», y cierra', () => {
    fixture.componentInstance.formulario.controls.servicioId.setValue('');
    fixture.componentInstance.formulario.controls.confirmadoPorNegocio.setValue(true);
    fixture.componentInstance.agregarPaso();
    const nuevo = fixture.componentInstance.pasos.at(2);
    nuevo.patchValue({ nombre: 'Aviso de nueva aplicación', tipo: 'reactivacion', diasDesdeServicio: 120, ventanaDias: 15 });
    fixture.detectChanges();
    raiz().querySelector<HTMLButtonElement>('[data-prueba="guardar"]')!.click();

    expect(servicio.guardar).toHaveBeenCalledTimes(1);
    const [id, cuerpo] = servicio.guardar.calls.mostRecent().args as [string, ProtocoloEdicion];
    expect(id).toBe('p-consultoria');
    expect(cuerpo.servicioId).toBeNull();
    expect(cuerpo.confirmadoPorNegocio).toBeTrue();
    expect(cuerpo.hitos.map(h => [h.tipo, h.diasDesdeServicio])).toEqual([
      ['seguimiento', 1],
      ['control', 21],
      ['reactivacion', 120],
    ]);
    expect(cerrar).toHaveBeenCalledWith(true);
  });

  it('no guarda un paso sin nombre y lo dice en palabras', () => {
    fixture.componentInstance.agregarPaso();
    fixture.detectChanges();
    raiz().querySelector<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    expect(servicio.guardar).not.toHaveBeenCalled();
    expect(raiz().textContent).toContain('El nombre va de 3 a 120 caracteres.');
  });

  it('cada paso dice a quién se escala; cambiarlo es cambiar los pasos y viaja en el cuerpo', () => {
    const selector = raiz().querySelectorAll<HTMLElement>('[data-prueba="escalar-a"]')[1]!;
    expect(valorDelSelector(selector)).toBe('profesional');
    elegirOpcion(selector, undefined, 'auxiliar');
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="aviso-version"]')).not.toBeNull();
    raiz().querySelector<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    const [, cuerpo] = servicio.guardar.calls.mostRecent().args as [string, ProtocoloEdicion];
    expect(cuerpo.hitos.map(h => h.escalarA)).toEqual(['profesional', 'auxiliar']);
  });

  it('cada campo que se configura trae su ayuda (?)', () => {
    const ayudas = raiz().querySelectorAll('app-ayuda');
    // Nombre, servicio, descripción, confirmación y, por paso: nombre, tipo, día, margen, a quién, foto y guía.
    expect(ayudas.length).toBe(4 + 7 * 2);
  });

  it('no deja quitar el único paso', () => {
    fixture.componentInstance.quitarPaso(0);
    fixture.detectChanges();
    expect(fixture.componentInstance.pasos.length).toBe(1);
    expect(raiz().querySelector<HTMLButtonElement>('[data-prueba="quitar-paso"]')!.disabled).toBeTrue();
  });
});
