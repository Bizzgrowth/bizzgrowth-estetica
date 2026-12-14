import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { PrecioServicioVista, ServicioVista } from '@bizzgrowth-crm/contratos';
import { PreciosService } from '../../../../core/shared/services/precios.service';
import { FormularioPrecioComponent } from './formulario-precio.component';
import { HistorialPrecioComponent } from './historial-precio.component';
import { PreciosServicioComponent } from './precios-servicio.component';

/**
 * Los precios por cantidad, rango o zona de un servicio: son la sección «Precios y
 * condiciones» de su ficha en «Servicios» (antes, un diálogo de «Catálogo y precios»; antes aún, la página
 * `/panel/precios`). Pide solo los de ese servicio, escribe solo quien administra, el formulario llega con el
 * servicio ya elegido y guardar vuelve a pedir la lista.
 */

interface Entradas {
  servicio: ServicioVista;
  puedeAdministrar: boolean;
}

const SERVICIO = {
  id: 'p-1',
  codigo: 'LUN',
  nombre: 'Retiro de lunar',
  categoria: 'Dermatología',
  descripcionPublica: 'Retiro de lunares.',
  requiereAsesoria: true,
  activo: true,
} as ServicioVista;

const REGLA: PrecioServicioVista = {
  id: 'r-1',
  servicioId: 'p-1',
  servicioCodigo: 'LUN',
  servicioNombre: 'Retiro de lunar',
  servicioActivo: true,
  esEjemplo: false,
  tipo: 'por_cantidad',
  cantidadDesde: 2,
  cantidadHasta: 2,
  zona: null,
  unidad: 'unidad',
  valorCop: 2800000,
  formaValor: 'total',
  vigenteDesde: '2026-01-01',
  vigenteHasta: null,
  nota: null,
  version: 3,
  estado: 'vigente',
  creadoPor: 'Admin',
  creadoEn: '2026-10-26T15:00:00.000Z',
  actualizadoPor: 'Admin',
  actualizadoEn: '2026-10-26T15:00:00.000Z',
};

describe('PreciosServicioComponent · precios de un servicio', () => {
  let fixture: ComponentFixture<PreciosServicioComponent>;
  let abrir: jasmine.Spy;
  let listar: jasmine.Spy;

  async function montar(datos: Partial<Entradas> = {}, items: PrecioServicioVista[] = [REGLA]): Promise<void> {
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(false) });
    listar = jasmine.createSpy('listar').and.returnValue(of({ items, hoy: '2026-11-16' }));
    await TestBed.configureTestingModule({
      imports: [PreciosServicioComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PreciosService, useValue: { listar } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(PreciosServicioComponent);
    const entradas: Entradas = { servicio: SERVICIO, puedeAdministrar: true, ...datos };
    fixture.componentRef.setInput('servicio', entradas.servicio);
    fixture.componentRef.setInput('puedeAdministrar', entradas.puedeAdministrar);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = (selector: string) => raiz().querySelector<HTMLElement>(selector);

  it('pide solo los precios de ese servicio y muestra cantidad, valor en pesos y vigencia', async () => {
    await montar();
    expect(listar).toHaveBeenCalledOnceWith({ servicioId: 'p-1' });
    const fila = el('[data-prueba="precio-r-1"]');
    expect(fila?.textContent).toContain('2 unidades');
    expect(fila?.textContent).toContain('Desde 2026-01-01');
    expect(fila?.textContent).toContain('Vigente');
    expect(el('[data-prueba="precio-r-1"] [data-prueba="valor"]')?.textContent?.replace(/\s/g, '')).toContain('2.800.000');
  });

  it('sin textos internos: ni códigos de decisión ni nombres de tablas', async () => {
    await montar();
    const texto = raiz().textContent ?? '';
    for (const jerga of ['precio_decible', 'precios_servicio', '[EJEMPLO]']) expect(texto).not.toContain(jerga);
  });

  it('«Agregar precio» abre el formulario con el servicio ya elegido y guardar vuelve a pedir la lista', async () => {
    await montar();
    abrir.and.returnValue({ afterClosed: () => of(true) });
    el('[data-prueba="agregar-precio"]')?.click();
    const [componente, opciones] = abrir.calls.mostRecent().args as [unknown, { data: { modo: string; servicios: unknown[] } }];
    expect(componente).toBe(FormularioPrecioComponent);
    expect(opciones.data.modo).toBe('crear');
    expect(opciones.data.servicios).toEqual([{ id: 'p-1', codigo: 'LUN', nombre: 'Retiro de lunar', activo: true }]);
    expect(listar).toHaveBeenCalledTimes(2);
  });

  it('editar y cambiar valor abren el formulario con la regla', async () => {
    await montar();
    el('[data-prueba="editar"]')?.click();
    expect((abrir.calls.mostRecent().args[1] as { data: { modo: string } }).data.modo).toBe('editar');
    el('[data-prueba="nuevo-valor"]')?.click();
    expect((abrir.calls.mostRecent().args[1] as { data: { modo: string } }).data.modo).toBe('nuevo-valor');
  });

  it('sin administrar: solo ver y el historial', async () => {
    await montar({ puedeAdministrar: false });
    expect(el('[data-prueba="agregar-precio"]')).toBeNull();
    expect(el('[data-prueba="editar"]')).toBeNull();
    expect(el('[data-prueba="nuevo-valor"]')).toBeNull();
    el('[data-prueba="historial"]')?.click();
    expect(abrir.calls.mostRecent().args[0]).toBe(HistorialPrecioComponent);
  });

  it('un servicio de ejemplo no se edita ni recibe precios', async () => {
    await montar({ servicio: { ...SERVICIO, codigo: 'EJEMPLO-LUN' } }, [{ ...REGLA, esEjemplo: true }]);
    expect(el('[data-prueba="agregar-precio"]')).toBeNull();
    expect(el('[data-prueba="editar"]')).toBeNull();
  });

  it('sin precios lo dice; si falla la carga, deja reintentar', async () => {
    await montar({}, []);
    expect(el('[data-prueba="vacio"]')).not.toBeNull();
    listar.and.returnValue(throwError(() => new Error('caído')));
    fixture.componentInstance.cargar();
    fixture.detectChanges();
    expect(el('[data-prueba="fallo"]')).not.toBeNull();
  });
});
