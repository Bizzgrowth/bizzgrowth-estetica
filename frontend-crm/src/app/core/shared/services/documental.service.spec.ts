import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DocumentalService } from './documental.service';

/** El servicio de P7 (E-P7) habla solo con la API del CRM y arma bien el multipart. */
describe('DocumentalService (E-P7)', () => {
  let servicio: DocumentalService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    servicio = TestBed.inject(DocumentalService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('la carga va en multipart: los textos tal cual, personas y vencimiento en JSON, sin campos vacíos', () => {
    const archivo = new File(['%PDF-'], 'a.pdf', { type: 'application/pdf' });
    servicio
      .cargar(
        {
          categoria: 'pago',
          titulo: 'Factura [EJEMPLO]',
          descripcion: null,
          fechaVencimiento: '',
          personas: [{ tipo: 'proveedor', nombre: 'Proveedor [EJEMPLO]' }],
          vencimiento: { responsables: ['u-1', 'u-2'] },
        },
        archivo,
      )
      .subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/documentos') && r.method === 'POST');
    const cuerpo = peticion.request.body as FormData;
    expect(cuerpo.get('categoria')).toBe('pago');
    expect(cuerpo.has('descripcion')).toBeFalse();
    expect(cuerpo.has('fechaVencimiento')).toBeFalse();
    expect(JSON.parse(cuerpo.get('personas') as string)).toEqual([{ tipo: 'proveedor', nombre: 'Proveedor [EJEMPLO]' }]);
    expect(JSON.parse(cuerpo.get('vencimiento') as string)).toEqual({ responsables: ['u-1', 'u-2'] });
    expect((cuerpo.get('archivo') as File).name).toBe('a.pdf');
    peticion.flush({});
  });

  it('la descarga pide un Blob y el id va codificado', () => {
    servicio.descargar('a/b').subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/documentos/a%2Fb/archivo'));
    expect(peticion.request.responseType).toBe('blob');
    peticion.flush(new Blob(['x']));
  });

  it('confirmar manda el estado y la nota solo si la hay', () => {
    servicio.confirmar('v-1', 'en_tramite').subscribe();
    expect(http.expectOne(r => r.url.endsWith('/documentos/vencimientos/v-1/confirmar')).request.body).toEqual({ estado: 'en_tramite' });
    servicio.confirmar('v-1', 'resuelto', 'Renovado').subscribe();
    expect(http.expectOne(r => r.url.endsWith('/documentos/vencimientos/v-1/confirmar')).request.body).toEqual({ estado: 'resuelto', nota: 'Renovado' });
  });
});
