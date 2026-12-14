import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { ListaGuardada, PlantillaWhatsappVista, ResumenListaCampana } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { FormularioCampanaComponent } from './formulario-campana.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';

/**
 * crear una campaña con la lista del negocio. Se elige la plantilla,
 * se sube el archivo, se ve la revisión (válidos, repetidos, no válidos por
 * línea, ya en el CRM, nuevos) y, al guardar, se guarda la lista, se crea la
 * campaña y se calcula a quién le llegaría, para que otra persona la apruebe.
 */

const RESUMEN: ResumenListaCampana = {
  filas: 6,
  conEncabezado: true,
  separador: ';',
  validas: 4,
  invalidas: { total: 1, porMotivo: [{ motivo: 'no_es_celular_colombiano', texto: 'No es un celular', total: 1 }], lineas: [5] },
  duplicadas: { total: 1, lineas: [6] },
  existentes: { total: 2, clientes: 1, leads: 1 },
  nuevos: 2,
  creados: 0,
  sinNombre: 1,
  guardado: false,
};

const PLANTILLA = {
  id: 'p-6',
  nombre: 'dd_autorizacion_novedades_v1',
  categoria: 'marketing',
  estado: 'aprobada',
  cuerpo: 'Hola, ¿quieres recibir novedades del negocio por este medio?',
  esEjemplo: false,
} as unknown as PlantillaWhatsappVista;

describe('FormularioCampanaComponent · campaña desde una lista', () => {
  let fixture: ComponentFixture<FormularioCampanaComponent>;
  let component: FormularioCampanaComponent;
  let revisarLista: jasmine.Spy;
  let guardarLista: jasmine.Spy;
  let crearCampana: jasmine.Spy;
  let prepararCampana: jasmine.Spy;
  let cerrar: jasmine.Spy;
  let exito: jasmine.Spy;
  let error: jasmine.Spy;

  beforeEach(async () => {
    revisarLista = jasmine.createSpy('revisarLista').and.returnValue(of(RESUMEN));
    guardarLista = jasmine.createSpy('guardarLista').and.returnValue(of({ segmento: { id: 's-lista' }, resumen: { ...RESUMEN, guardado: true, creados: 2 } } as unknown as ListaGuardada));
    crearCampana = jasmine.createSpy('crearCampana').and.returnValue(of({ id: 'c-nueva' }));
    prepararCampana = jasmine.createSpy('prepararCampana').and.returnValue(of({ destinatarios: 1, excluidos: 3, excluidosPorControl: 0, estado: 'en_revision' }));
    cerrar = jasmine.createSpy('close');
    exito = jasmine.createSpy('exito');
    error = jasmine.createSpy('error');
    await TestBed.configureTestingModule({
      imports: [FormularioCampanaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: SegmentacionCampanasService, useValue: { segmentos: () => of({ items: [] }), revisarLista, guardarLista, crearCampana, vistaPrevia: () => of(null) } },
        { provide: PlantillasWhatsappService, useValue: { listar: () => of({ items: [PLANTILLA] }) } },
        { provide: SupervisionService, useValue: { prepararCampana } },
        { provide: NotificadorService, useValue: { exito, error, aviso: jasmine.createSpy('aviso') } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioCampanaComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  const guardarBoton = () => raiz().querySelector<HTMLButtonElement>('[data-prueba="guardar-campana"]')!;

  async function llenar(): Promise<void> {
    component.formulario.controls.nombre.setValue('Autorización a toda la base');
    elegirOpcion(raiz(), '[data-prueba="plantilla"]', 'p-6');
    await component.revisarArchivo(new File(['telefono;nombre\n3001234567;Ana\n'], 'clientes.csv', { type: 'text/csv' }));
    fixture.detectChanges();
  }

  it('la lista es el público por defecto y sin archivo revisado no se puede guardar', () => {
    expect(raiz().querySelector<HTMLInputElement>('[data-prueba="publico-lista"]')?.checked).toBeTrue();
    expect(raiz().querySelector('[data-prueba="archivo-lista"]')).not.toBeNull();
    expect(guardarBoton().disabled).toBeTrue();
  });

  it('al subir el archivo lo revisa y enseña válidos, ya en el CRM, nuevos, repetidos y no válidos con su línea, sin teléfonos', async () => {
    await llenar();
    expect(revisarLista).toHaveBeenCalledOnceWith('telefono;nombre\n3001234567;Ana\n');
    const resumen = raiz().querySelector('[data-prueba="resumen-lista"]')!;
    expect(resumen.querySelector('[data-prueba="validas"]')?.textContent?.trim()).toBe('4');
    expect(resumen.querySelector('[data-prueba="existentes"]')?.textContent?.trim()).toBe('2');
    expect(resumen.querySelector('[data-prueba="nuevos"]')?.textContent?.trim()).toBe('2');
    expect(resumen.querySelector('[data-prueba="duplicadas"]')?.textContent?.trim()).toBe('1');
    expect(raiz().querySelector('[data-prueba="lineas-invalidas"]')?.textContent).toContain('Líneas del archivo: 5');
    expect(raiz().querySelector('[data-prueba="sin-nombre"]')?.textContent).toContain('1 sin nombre');
    expect(guardarBoton().disabled).toBeFalse();
  });

  it('guardar: la lista, la campaña con la plantilla y su alcance; dice cuántos la recibirían y que otra persona la aprueba', async () => {
    await llenar();
    guardarBoton().click();
    const entrada = guardarLista.calls.mostRecent().args[0] as { nombre: string; contenido: string };
    expect(entrada.nombre).toContain('Autorización a toda la base · lista');
    expect(entrada.contenido).toBe('telefono;nombre\n3001234567;Ana\n');
    expect(crearCampana).toHaveBeenCalledOnceWith(jasmine.objectContaining({ segmentoGuardadoId: 's-lista', plantillaId: 'p-6', nombre: 'Autorización a toda la base' }));
    expect(prepararCampana).toHaveBeenCalledOnceWith('c-nueva');
    expect(String(exito.calls.mostRecent().args[0])).toContain('1 la recibirían y 3 quedan fuera');
    expect(String(exito.calls.mostRecent().args[0])).toContain('otra persona');
    expect(cerrar).toHaveBeenCalledOnceWith(true);
  });

  it('si la campaña no se crea, al volver a guardar no sube la lista otra vez', async () => {
    await llenar();
    crearCampana.and.returnValue(throwError(() => ({ codigo: 'validacion', mensaje: 'Revisa la campaña.' })));
    guardarBoton().click();
    expect(error).toHaveBeenCalled();
    crearCampana.and.returnValue(of({ id: 'c-nueva' }));
    fixture.detectChanges();
    guardarBoton().click();
    expect(guardarLista).toHaveBeenCalledTimes(1);
    expect(crearCampana).toHaveBeenCalledTimes(2);
  });

  it('un archivo que no se puede leer o una lista rechazada por el servidor se dicen en el formulario', async () => {
    await component.revisarArchivo(new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2])], 'viejo.xls'));
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="error-lista"]')?.textContent).toContain('.xlsx');
    revisarLista.and.returnValue(throwError(() => ({ codigo: 'validacion', mensaje: 'La lista tiene demasiadas filas.', detalles: [{ campo: 'contenido', mensaje: 'Hasta 5.000 filas.' }] })));
    await component.revisarArchivo(new File(['3001234567'], 'lista.csv'));
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="error-lista"]')?.textContent).toContain('Hasta 5.000 filas.');
    expect(guardarBoton().disabled).toBeTrue();
  });
});
