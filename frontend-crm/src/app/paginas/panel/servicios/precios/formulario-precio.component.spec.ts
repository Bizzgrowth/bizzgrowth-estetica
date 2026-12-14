import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { PrecioServicioVista, ServicioVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { FormularioPrecioComponent, leerEntero, type DatosFormularioPrecio } from './formulario-precio.component';
import { PreciosService } from '../../../../core/shared/services/precios.service';

/** el valor va en pesos enteros, sin puntos ni decimales; editar pide el motivo. */

const PRECIO = {
  id: 'r-1',
  servicioId: 'p-1',
  servicioNombre: 'Consultoría',
  tipo: 'por_rango',
  cantidadDesde: 1,
  cantidadHasta: 10,
  zona: null,
  unidad: 'unidad',
  valorCop: 30000,
  formaValor: 'por_unidad',
  vigenteDesde: '2026-01-01',
  vigenteHasta: null,
  nota: null,
} as PrecioServicioVista;

describe('FormularioPrecioComponent · valor entero y motivo', () => {
  let fixture: ComponentFixture<FormularioPrecioComponent>;
  let servicio: { crear: jasmine.Spy; editar: jasmine.Spy; nuevoValor: jasmine.Spy };
  let cerrar: jasmine.Spy;

  async function montar(datos: DatosFormularioPrecio): Promise<void> {
    servicio = {
      crear: jasmine.createSpy('crear').and.returnValue(of({})),
      editar: jasmine.createSpy('editar').and.returnValue(of({})),
      nuevoValor: jasmine.createSpy('nuevoValor').and.returnValue(of({})),
    };
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [FormularioPrecioComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PreciosService, useValue: servicio },
        { provide: MAT_DIALOG_DATA, useValue: datos },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioPrecioComponent);
    fixture.detectChanges();
  }

  const el = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
  function escribir(selector: string, valor: string): void {
    const input = el(selector) as HTMLInputElement;
    input.value = valor;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('leerEntero solo acepta dígitos', () => {
    expect(leerEntero('1500000')).toBe(1500000);
    for (const malo of ['1.500.000', '1500000,5', '1500000.5', '1e6', '-5', '0', '01', ' ', '$1500000']) {
      expect(leerEntero(malo)).withContext(malo).toBeNull();
    }
  });

  it('crear: con «1.500.000» no llama al servidor; con 1500000 manda el entero y los límites del tipo', async () => {
    await montar({ modo: 'crear', servicios: [{ id: 'p-1', codigo: 'LUN', nombre: 'Lunar', activo: true } as ServicioVista] });
    fixture.componentInstance.servicioId.set('p-1');
    escribir('[data-prueba="valor"]', '1.500.000');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(servicio.crear).not.toHaveBeenCalled();
    expect(el('[data-prueba="error-valor"]')).not.toBeNull();

    escribir('[data-prueba="valor"]', '1500000');
    expect(el('[data-prueba="valor-legible"]')?.textContent?.replace(/\s/g, '')).toContain('1.500.000');
    fixture.componentInstance.guardar();
    const enviado = servicio.crear.calls.mostRecent().args[0] as Record<string, unknown>;
    expect(enviado).toEqual(
      jasmine.objectContaining({ servicioId: 'p-1', tipo: 'por_cantidad', cantidadDesde: 1, cantidadHasta: null, zona: null, valorCop: 1500000, formaValor: 'total' }),
    );
    expect(cerrar).toHaveBeenCalledWith(true);
  });

  it('desde la fila de un servicio: no pregunta cuál y lo manda', async () => {
    await montar({ modo: 'crear', servicios: [{ id: 'p-9', codigo: 'LUN', nombre: 'Lunar', activo: true }] });
    expect(el('[data-prueba="servicio"]')).toBeNull();
    expect(el('.contexto')?.textContent).toContain('Lunar');
    escribir('[data-prueba="valor"]', '500000');
    fixture.componentInstance.guardar();
    expect(servicio.crear.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ servicioId: 'p-9', valorCop: 500000 }));
  });

  it('el aviso no usa códigos internos', async () => {
    await montar({ modo: 'crear', servicios: [{ id: 'p-9', codigo: 'LUN', nombre: 'Lunar', activo: true }] });
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain;
  });

  it('por zona: sin cantidades y por unidad por defecto', async () => {
    await montar({ modo: 'crear', servicios: [{ id: 'p-1', codigo: 'LUN', nombre: 'Lunar', activo: true } as ServicioVista] });
    fixture.componentInstance.servicioId.set('p-1');
    fixture.componentInstance.elegirTipo('por_zona');
    fixture.detectChanges();
    escribir('[data-prueba="zona"]', ' Rostro completo ');
    escribir('[data-prueba="valor"]', '900000');
    fixture.componentInstance.guardar();
    expect(servicio.crear.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({ tipo: 'por_zona', cantidadDesde: null, cantidadHasta: null, zona: 'Rostro completo', formaValor: 'por_unidad' }),
    );
  });

  it('editar exige el motivo', async () => {
    await montar({ modo: 'editar', precio: PRECIO, servicios: [] });
    escribir('[data-prueba="valor"]', '35000');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(servicio.editar).not.toHaveBeenCalled();
    expect(el('[data-prueba="error-motivo"]')).not.toBeNull();
    escribir('[data-prueba="motivo"]', 'Lista de noviembre');
    fixture.componentInstance.guardar();
    expect(servicio.editar).toHaveBeenCalledWith('r-1', jasmine.objectContaining({ valorCop: 35000, motivo: 'Lista de noviembre', cantidadHasta: 10 }));
  });

  it('nuevo valor desde una fecha manda valor, fecha y motivo', async () => {
    await montar({ modo: 'nuevo-valor', precio: PRECIO, servicios: [] });
    escribir('[data-prueba="valor"]', '32000');
    escribir('[data-prueba="desde"]', '2026-12-01');
    escribir('[data-prueba="motivo"]', 'Subida');
    fixture.componentInstance.guardar();
    expect(servicio.nuevoValor).toHaveBeenCalledWith('r-1', { valorCop: 32000, desde: '2026-12-01', motivo: 'Subida' });
  });
});
