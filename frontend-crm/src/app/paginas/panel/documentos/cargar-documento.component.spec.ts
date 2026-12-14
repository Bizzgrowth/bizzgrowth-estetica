import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { CatalogoDocumental, CodigoPermiso, DocumentoVista } from '@bizzgrowth-crm/contratos';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { CargarDocumentoComponent } from './cargar-documento.component';

/**
 * «Cargar documento» en un panel encima: tipos y tamaño del contrato, la categoría negocio pide dónde está (sin
 * archivo) con una frase simple, y el vencimiento exige dos responsables y la fecha. Las peticiones pasan por el
 * servicio real y `HttpTestingController`: ninguna sale a la red. Datos [EJEMPLO].
 */

const CATALOGO: CatalogoDocumental = {
  categorias: [
    { codigo: 'camara_comercio', nombre: 'Cámara de comercio', negocio: false, sensible: false, exigeVencimiento: true, criticidadDefecto: 'alto' },
    { codigo: 'historia_negocio', nombre: 'Ficha del cliente (referencia)', negocio: true, sensible: true, exigeVencimiento: false, criticidadDefecto: null },
    { codigo: 'nomina', nombre: 'Nómina', negocio: false, sensible: true, exigeVencimiento: false, criticidadDefecto: null },
  ],
  permitidas: ['camara_comercio', 'historia_negocio'],
  responsables: [
    { id: 'u-1', nombre: 'Responsable [EJEMPLO] uno' },
    { id: 'u-2', nombre: 'Responsable [EJEMPLO] dos' },
  ],
  personas: [],
};

describe('CargarDocumentoComponent', () => {
  let fixture: ComponentFixture<CargarDocumentoComponent>;
  let component: CargarDocumentoComponent;
  let http: HttpTestingController;
  let cerrar: jasmine.Spy;
  let error: jasmine.Spy;

  beforeEach(async () => {
    cerrar = jasmine.createSpy('close');
    error = jasmine.createSpy('error');
    const permisos: CodigoPermiso[] = ['documento:leer'];
    await TestBed.configureTestingModule({
      imports: [CargarDocumentoComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error, aviso: jasmine.createSpy('aviso') } },
        {
          provide: SesionService,
          useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), usuario: signal({ id: 'u-1', permisos }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CargarDocumentoComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/documentos/catalogo')).flush(CATALOGO);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  const raiz = () => fixture.nativeElement as HTMLElement;

  function cambiar(selector: string, valor: string): void {
    const caja = raiz().querySelector<HTMLElement>(selector);
    if (!caja) throw new Error(`no está ${selector}`);
    if (caja.closest('app-selector')) elegirOpcion(raiz(), selector, valor);
    else {
      (caja as HTMLInputElement).value = valor;
      caja.dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
  }

  it('los tipos y el tamaño del archivo salen del contrato; sin paréntesis dentro de paréntesis', () => {
    expect(raiz().querySelector('[data-carga-archivo]')?.getAttribute('accept')).toContain('application/pdf');
    expect(raiz().querySelector('[data-carga-archivo]')?.getAttribute('accept')).toContain('.docx');
    expect(raiz().textContent).toContain('PDF, JPG, PNG, TXT o Word (.docx), hasta 10 MB.');
    expect(raiz().textContent).not.toContain('(referencia))');
  });

  it('categoría negocio: sin archivo, con dónde está y una frase simple; las categorías no asignadas no salen', () => {
    expect(opcionesDelSelector(raiz(), '[data-carga-categoria]').map(o => o.valor)).toEqual(['', 'camara_comercio', 'historia_negocio']);
    cambiar('[data-carga-categoria]', 'historia_negocio');
    expect(raiz().querySelector('[data-carga-archivo]')).toBeNull();
    expect(raiz().querySelector('[data-pista-negocio]')?.textContent).toContain('no se sube el archivo');
    cambiar('[data-carga-titulo]', 'Historia [EJEMPLO]');
    expect(raiz().querySelector<HTMLButtonElement>('[data-carga-enviar]')!.disabled).toBeTrue();
    cambiar('[data-carga-referencia]', 'MK-1');
    expect(raiz().querySelector<HTMLButtonElement>('[data-carga-enviar]')!.disabled).toBeFalse();
    component.enviar();
    const carga = http.expectOne(r => r.url.endsWith('/documentos') && r.method === 'POST');
    const cuerpo = carga.request.body as FormData;
    expect(cuerpo.get('categoria')).toBe('historia_negocio');
    expect(cuerpo.get('referenciaExterna')).toBe('MK-1');
    expect(cuerpo.get('archivo')).toBeNull();
    const cargado = { id: 'd-2', titulo: 'Historia [EJEMPLO]' } as DocumentoVista;
    carga.flush(cargado);
    expect(cerrar).toHaveBeenCalledWith(cargado);
  });

  it('con vencimiento exige dos responsables y la fecha; envía el archivo y el vencimiento como JSON; un error de la API queda en su campo', () => {
    cambiar('[data-carga-categoria]', 'camara_comercio');
    cambiar('[data-carga-titulo]', 'Cámara [EJEMPLO] 2027');
    component.archivo.set(new File(['%PDF-1.4'], 'camara.pdf', { type: 'application/pdf' }));
    const vigilar = raiz().querySelector<HTMLInputElement>('[data-carga-vigilar]')!;
    vigilar.checked = true;
    vigilar.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(raiz().querySelector('[data-falta]')?.textContent).toContain('al menos 2 responsables');
    for (const id of ['u-1', 'u-2']) {
      const casilla = raiz().querySelector<HTMLInputElement>(`[data-responsable="${id}"]`)!;
      casilla.checked = true;
      casilla.dispatchEvent(new Event('change'));
    }
    cambiar('[data-carga-vence]', '2027-03-31');
    expect(raiz().querySelector<HTMLButtonElement>('[data-carga-enviar]')!.disabled).toBeFalse();
    component.enviar();
    const carga = http.expectOne(r => r.url.endsWith('/documentos') && r.method === 'POST');
    const cuerpo = carga.request.body as FormData;
    expect((cuerpo.get('archivo') as File).name).toBe('camara.pdf');
    expect(JSON.parse(cuerpo.get('vencimiento') as string)).toEqual({ responsables: ['u-1', 'u-2'], criticidad: null, escalamientoUsuarioId: null });
    carga.flush({ codigo: 'validacion', mensaje: 'Revisa el documento.', detalles: [{ campo: 'titulo', mensaje: 'Entre 3 y 200 caracteres.' }] }, { status: 422, statusText: 'Unprocessable' });
    fixture.detectChanges();
    expect(error).toHaveBeenCalled();
    expect(cerrar).not.toHaveBeenCalled();
    expect(component.errorDe('titulo')).toBe('Entre 3 y 200 caracteres.');
  });
});
