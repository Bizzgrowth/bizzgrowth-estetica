import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { RespuestasIaService } from './respuestas-ia.service';

/**
 * 31B: el nombre o el teléfono del cliente nunca va en la URL (quedaría
 * en los registros del proxy y en el historial): la lista por `GET` lo descarta
 * y la búsqueda lo manda en el cuerpo de un `POST`.
 */
describe('RespuestasIaService', () => {
  let servicio: RespuestasIaService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    servicio = TestBed.inject(RespuestasIaService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('la lista por GET no lleva el cliente en la URL, aunque venga en los filtros', () => {
    servicio.listar({ desde: '2026-10-20', bandeja: 4, cliente: '+57 300 111 0201' }, '9-101').subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('respuestas-ia'));
    expect(peticion.request.method).toBe('GET');
    expect(peticion.request.urlWithParams).not.toContain('cliente');
    expect(peticion.request.urlWithParams).not.toContain('300');
    expect(peticion.request.params.get('desde')).toBe('2026-10-20');
    expect(peticion.request.params.get('cursor')).toBe('9-101');
    peticion.flush({});
  });

  it('la búsqueda va por POST con el cliente, los filtros y el cursor en el cuerpo', () => {
    servicio.buscar({ desde: '2026-10-20', marca: 'todas', cliente: 'María' }, '9-101').subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('respuestas-ia/busqueda'));
    expect(peticion.request.method).toBe('POST');
    expect(peticion.request.urlWithParams).not.toContain('Mar');
    expect(peticion.request.body).toEqual({ desde: '2026-10-20', marca: 'todas', cliente: 'María', cursor: '9-101' });
    peticion.flush({});
  });

  it('el informe y su CSV van por GET con meses, bandeja y separador', () => {
    servicio.informe({ desde: '2026-09', hasta: '2026-10', bandeja: 4 }).subscribe();
    const informe = http.expectOne(r => r.url.endsWith('respuestas-ia/informe'));
    expect(informe.request.params.get('desde')).toBe('2026-09');
    expect(informe.request.params.get('bandeja')).toBe('4');
    informe.flush({});
    servicio.informeCsv({ desde: '2026-09' }, ';').subscribe();
    const csv = http.expectOne(r => r.url.endsWith('respuestas-ia/informe/csv'));
    expect(csv.request.params.get('separador')).toBe(';');
    csv.flush({ nombre: 'x.csv', csv: '' });
  });
});
