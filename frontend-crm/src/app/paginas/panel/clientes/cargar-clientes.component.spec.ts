import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { CargaClientesVista, ResumenCargaClientes } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { CargaClientesService } from './carga-clientes.service';
import { CADA_MS_AVANCE_CLIENTES, CargarClientesComponent } from './cargar-clientes.component';

/**
 * «Clientes › Cargar clientes». Se revisa el archivo (resumen sin datos de las personas: cifras,
 * líneas con error y su motivo, avisos), se carga y se sigue el avance cada 2 s hasta que termina; se puede cancelar.
 * Datos inventados.
 */
const RESUMEN: ResumenCargaClientes = {
  filas: 6,
  columnas: ['nombres', 'apellidos', 'documento', 'celular'],
  separador: ';',
  nuevos: 3,
  existentes: 1,
  leads: 1,
  repetidas: 0,
  conError: 1,
  porMotivo: { sin_apellido: 1 },
  errores: [{ linea: 5, motivo: 'sin_apellido' }],
  sinTipoDocumento: 2,
  documentoDescartado: 0,
  avisos: ['El archivo no trae documento: los clientes se reconocen solo por el celular.'],
};

function carga(cambios: Partial<CargaClientesVista> = {}): CargaClientesVista {
  return {
    id: 'c-1',
    nombre: 'Clientes noviembre',
    estado: 'en_curso',
    leads: 'pasar',
    total: 6,
    procesadas: 1,
    creados: 0,
    completados: 0,
    sinCambios: 0,
    leadsPasados: 0,
    omitidas: 0,
    conError: 1,
    avance: 16,
    creadaPor: 'Gestión',
    creadaEn: '2026-11-21T15:00:00.000Z',
    terminadaEn: null,
    ...cambios,
  };
}

const CSV = 'Nombres;Apellidos;Celular\nAna;Ejemplo Prueba;3000000001\n';

describe('CargarClientesComponent ·  cargar clientes desde Excel o CSV', () => {
  let fixture: ComponentFixture<CargarClientesComponent>;
  let servicio: { revisar: jasmine.Spy; iniciar: jasmine.Spy; listar: jasmine.Spy; detalle: jasmine.Spy; cancelar: jasmine.Spy };
  let cerrar: jasmine.Spy;
  /** Lo que contesta la confirmación de «Cancelar la carga». */
  let respuesta = true;
  const dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) })) };

  async function montar(lista: CargaClientesVista[] = []): Promise<void> {
    servicio = {
      revisar: jasmine.createSpy('revisar').and.returnValue(of(RESUMEN)),
      iniciar: jasmine.createSpy('iniciar').and.returnValue(of(carga())),
      listar: jasmine.createSpy('listar').and.returnValue(of(lista)),
      detalle: jasmine.createSpy('detalle'),
      cancelar: jasmine.createSpy('cancelar').and.returnValue(of(carga({ estado: 'cancelada' }))),
    };
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [CargarClientesComponent],
      providers: [
        provideNoopAnimations(),
        { provide: CargaClientesService, useValue: servicio },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    })
      // El componente trae su propio MatDialog (MatDialogModule): la confirmación se responde aquí.
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    fixture = TestBed.createComponent(CargarClientesComponent);
    fixture.detectChanges();
  }

  const dom = () => fixture.nativeElement as HTMLElement;
  const texto = (selector: string) => dom().querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const archivo = (contenido: string) => Object.assign(new Blob([contenido], { type: 'text/csv' }), { name: 'clientes-noviembre.csv' });

  it('revisar: manda el texto del archivo y muestra las cifras, la línea con error y su motivo, sin datos de las personas', async () => {
    await montar();
    await fixture.componentInstance.revisarArchivo(archivo(CSV));
    fixture.detectChanges();
    expect(servicio.revisar).toHaveBeenCalledOnceWith(CSV);
    expect(texto('[data-prueba="nuevos"]')).toContain('3');
    expect(texto('[data-prueba="existentes"]')).toContain('1');
    expect(texto('[data-prueba="leads"]')).toContain('1');
    expect(texto('[data-prueba="errores"]')).toContain('Fila 5: Sin primer apellido.');
    expect(texto('[data-prueba="aviso-resumen"]')).toContain('solo por el celular');
    expect(texto('[data-prueba="resumen"]')).toContain('2 documentos sin tipo se toman como cédula');
    expect(fixture.componentInstance.nombre).toBe('clientes-noviembre');
    expect(dom().textContent).not.toContain('3000000001');
  });

  it('cargar: los leads de la lista pasan a cliente siempre; no se ofrece «dejar»; manda nombre, texto y «pasar»', async () => {
    await montar();
    await fixture.componentInstance.revisarArchivo(archivo(CSV));
    fixture.detectChanges();
    expect(texto('[data-accion="cargar"]')).toBe('Cargar 5 clientes');
    expect(dom().querySelector('input[name="leads"]')).toBeNull();
    expect(texto('[data-prueba="leads-pasan"]')).toContain('pasa a cliente');
    (dom().querySelector('[data-accion="cargar"]') as HTMLButtonElement).click();
    expect(servicio.iniciar).toHaveBeenCalledOnceWith({ nombre: 'clientes-noviembre', contenido: CSV, leads: 'pasar' });
  });

  it('avance: consulta cada 2 s hasta que termina, muestra las cifras y al cerrar avisa que Clientes cambió', async () => {
    await montar();
    const c = fixture.componentInstance;
    c.nombre = 'Clientes noviembre';
    c.contenido.set(CSV);
    c.resumen.set(RESUMEN);
    servicio.detalle.and.returnValues(of(carga({ procesadas: 4, avance: 66, creados: 2 })), of(carga({ estado: 'terminada', procesadas: 6, avance: 100, creados: 3, completados: 1, leadsPasados: 1 })));
    jasmine.clock().install();
    try {
      c.cargar();
      fixture.detectChanges();
      expect(texto('[data-prueba="avance"]')).toContain('1 de 6 filas');
      jasmine.clock().tick(CADA_MS_AVANCE_CLIENTES);
      fixture.detectChanges();
      expect(texto('[data-prueba="avance"]')).toContain('4 de 6 filas (66 %)');
      jasmine.clock().tick(CADA_MS_AVANCE_CLIENTES);
      fixture.detectChanges();
      expect(texto('[data-prueba="avance"]')).toContain('Terminada');
      expect(texto('[data-prueba="cifras-carga"]')).toContain('Eran leads y pasaron a cliente: 1');
      jasmine.clock().tick(CADA_MS_AVANCE_CLIENTES * 3);
      expect(servicio.detalle).toHaveBeenCalledTimes(2);
    } finally {
      jasmine.clock().uninstall();
    }
    c.cerrar();
    expect(cerrar).toHaveBeenCalledWith(true);
  });

  it('al abrir con una carga en curso, la sigue; «Cancelar la carga» la cancela', async () => {
    await montar([carga(), carga({ id: 'c-0', nombre: 'Listado asesoras', estado: 'terminada', avance: 100 })]);
    expect(texto('[data-prueba="avance"]')).toContain('Clientes noviembre');
    expect(texto('[data-prueba="recientes"]')).toContain('Listado asesoras');
    // Primero pregunta, en rojo: con el no, sigue cargando.
    respuesta = false;
    dialogo.open.calls.reset();
    (dom().querySelector('[data-accion="cancelar-carga"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeTrue();
    expect(dialogo.open.calls.mostRecent().args[1].data.detalle).toContain('Clientes noviembre');
    expect(servicio.cancelar).not.toHaveBeenCalled();
    respuesta = true;
    (dom().querySelector('[data-accion="cancelar-carga"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(servicio.cancelar).toHaveBeenCalledOnceWith('c-1');
    expect(texto('[data-prueba="avance"]')).toContain('Cancelada');
    fixture.componentInstance.cerrar();
    expect(cerrar).toHaveBeenCalledWith(true);
  });

  it('un archivo que el servidor no acepta: su mensaje, sin botón de cargar activo', async () => {
    await montar();
    servicio.revisar.and.returnValue(throwError(() => ({ mensaje: 'No encontramos la columna del celular.', detalles: [{ mensaje: 'Llama «Celular» a la columna.' }] })));
    await fixture.componentInstance.revisarArchivo(archivo('Nombres;Apellidos\nAna;Ejemplo\n'));
    fixture.detectChanges();
    expect(texto('[data-prueba="error-carga"]')).toContain('No encontramos la columna del celular.');
    expect((dom().querySelector('[data-accion="cargar"]') as HTMLButtonElement).disabled).toBeTrue();
  });
});
