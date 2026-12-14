import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { ExportacionService, type ArchivoExportado } from '../../../core/shared/services/exportacion.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ExportarDatosComponent } from './exportar-datos.component';
import { opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Exportar datos: solo con `exportar:gestionar`; qué exportar
 * (clientes, leads o citas), el rango de fechas opcional y el botón. Nada
 * más en la pantalla. Datos inventados.
 */

function archivo(parcial: Partial<ArchivoExportado> = {}): ArchivoExportado {
  return {
    entidad: 'leads',
    nombre: 'leads-2026-10-27.csv',
    contenido: 'hola',
    filas: 1,
    avisos: [],
    ...parcial,
  };
}

describe('ExportarDatosComponent', () => {
  let fixture: ComponentFixture<ExportarDatosComponent>;
  let exportar: jasmine.Spy;
  let guardar: jasmine.Spy;

  async function montar(permisos: string[], respuesta: ArchivoExportado = archivo()): Promise<void> {
    exportar = jasmine.createSpy('exportar').and.returnValue(of(respuesta));
    await TestBed.configureTestingModule({
      imports: [ExportarDatosComponent],
      providers: [
        provideNoopAnimations(),
        { provide: ExportacionService, useValue: { exportar } },
        { provide: SesionService, useValue: { puede: (permiso: string) => permisos.includes(permiso) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ExportarDatosComponent);
    guardar = spyOn(fixture.componentInstance, 'guardarArchivo');
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function descargar(): Promise<void> {
    raiz().querySelector<HTMLButtonElement>('[data-descargar]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  it('es una pantalla propia, «Exportar datos», con su título', async () => {
    await montar(['exportar:gestionar']);
    expect(raiz().querySelector('app-cabecera-pagina')).not.toBeNull();
    expect(raiz().querySelector('[data-exportar]')).not.toBeNull();
  });

  it('solo qué exportar (clientes, leads, citas), desde, hasta y el botón', async () => {
    await montar(['exportar:gestionar']);
    const opciones = opcionesDelSelector(raiz(), '[data-entidad]').map(o => o.texto);
    expect(opciones).toEqual(['Clientes', 'Leads', 'Citas']);
    expect(raiz().querySelector('[data-desde]')).not.toBeNull();
    expect(raiz().querySelector('[data-hasta]')).not.toBeNull();
    // Un desplegable del panel (su campo es un botón y trae un buscador interno, que no cuentan), dos fechas y el botón.
    expect(raiz().querySelectorAll('app-selector').length).toBe(1);
    expect(raiz().querySelectorAll('input:not(.selector__buscar-campo):not([type="hidden"])').length).toBe(2);
    expect(raiz().querySelectorAll('button:not(.selector__disparador)').length).toBe(1);
    const texto = raiz().textContent ?? '';
    for (const jerga of ['SHA', 'JSON', 'Chatwoot', 'kill switch', 'proveedor', 'Art.', 'Bogotá', 'hash', 'descifrad']) {
      expect(texto).not.toContain(jerga);
    }
  });

  it('descarga la entidad elegida con el rango y guarda el archivo', async () => {
    await montar(['exportar:gestionar']);
    const componente = fixture.componentInstance;
    componente.elegirEntidad('citas');
    componente.desde.set('2026-10-01');
    componente.hasta.set('2026-10-27');
    fixture.detectChanges();
    await descargar();
    expect(exportar).toHaveBeenCalledOnceWith('citas', { desde: '2026-10-01', hasta: '2026-10-27' });
    expect(guardar).toHaveBeenCalledOnceWith(jasmine.objectContaining({ contenido: 'hola' }));
    expect(raiz().querySelector('[data-aviso]')).toBeNull();
  });

  it('sin fechas no manda rango', async () => {
    await montar(['exportar:gestionar']);
    await descargar();
    expect(exportar).toHaveBeenCalledOnceWith('clientes', {});
  });

  it('si el archivo vino cortado, lo dice', async () => {
    await montar(['exportar:gestionar'], archivo({ avisos: ['El archivo trae solo los 10.000 registros más recientes.'] }));
    await descargar();
    expect(raiz().querySelector('[data-aviso]')?.textContent).toContain('10.000 registros');
  });

  it('el archivo se guarda con el contenido exacto, como CSV', async () => {
    await montar(['exportar:gestionar']);
    const creado = spyOn(URL, 'createObjectURL').and.returnValue('blob:prueba');
    spyOn(URL, 'revokeObjectURL');
    const clic = spyOn(HTMLAnchorElement.prototype, 'click');
    const componente = fixture.componentInstance;
    guardar.and.callThrough();
    componente.guardarArchivo(archivo({ contenido: String.fromCharCode(0xfeff) + '"id"' }));
    const blob = creado.calls.mostRecent().args[0] as Blob;
    expect(blob.type).toBe('text/csv; charset=utf-8');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([0xef, 0xbb, 0xbf, 0x22, 0x69, 0x64, 0x22]));
    expect(clic).toHaveBeenCalledTimes(1);
  });
});
