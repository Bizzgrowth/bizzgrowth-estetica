import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AjustesService } from '../../../core/shared/services/ajustes.service';

/**
 * `AjustesService.auditoria` (rediseño): `GET /api/auditoria`
 * con `desde` y `hasta` (AAAA-MM-DD, días del negocio) solo cuando hay valor.
 * Vive junto a la pantalla porque es la única que lo usa.
 */
describe('AjustesService · auditoria con rango de fechas', () => {
  let servicio: AjustesService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    servicio = TestBed.inject(AjustesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sin filtro no manda parámetros', () => {
    servicio.auditoria().subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/auditoria'));
    expect(peticion.request.method).toBe('GET');
    expect(peticion.request.params.keys()).toEqual([]);
    peticion.flush({ items: [] });
  });

  it('manda «desde» y «hasta» cuando los hay', () => {
    servicio.auditoria({ desde: '2026-11-10', hasta: '2026-11-12' }).subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/auditoria'));
    expect(peticion.request.params.get('desde')).toBe('2026-11-10');
    expect(peticion.request.params.get('hasta')).toBe('2026-11-12');
    expect(peticion.request.params.has('cuentaId')).toBeFalse();
    peticion.flush({ items: [] });
  });

  it('un extremo nulo no se envía', () => {
    servicio.auditoria({ desde: null, hasta: '2026-11-12' }).subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/auditoria'));
    expect(peticion.request.params.has('desde')).toBeFalse();
    expect(peticion.request.params.get('hasta')).toBe('2026-11-12');
    peticion.flush({ items: [] });
  });

  it('conserva el filtro de cuenta', () => {
    servicio.auditoria({ cuentaId: 'c-1', desde: '2026-11-10' }).subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/auditoria'));
    expect(peticion.request.params.get('cuentaId')).toBe('c-1');
    expect(peticion.request.params.get('desde')).toBe('2026-11-10');
    peticion.flush({ items: [] });
  });
});
