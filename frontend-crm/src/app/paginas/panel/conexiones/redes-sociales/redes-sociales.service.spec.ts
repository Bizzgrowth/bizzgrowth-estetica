import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { EntradaReglaPalabraClave } from '@bizzgrowth-crm/contratos';
import { RedesSocialesService } from './redes-sociales.service';

/** El servicio de «Instagram y Facebook» habla solo con `/api/redes-sociales`, con el verbo de cada acción. */
describe('RedesSocialesService', () => {
  let servicio: RedesSocialesService;
  let http: HttpTestingController;

  const ENTRADA: EntradaReglaPalabraClave = {
    nombre: 'Precios [EJEMPLO]',
    redes: ['instagram'],
    cuentas: [],
    palabras: ['precio'],
    publicaciones: [],
    exclusiones: [],
    respuestasPublicas: ['Te escribimos por privado.'],
    mensajesPrivados: [],
    porcentaje: 30,
    topeDiario: 20,
    esperaMinima: 60,
    esperaMaxima: 300,
    unaPorPersona: true,
    activa: false,
    orden: 0,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    servicio = TestBed.inject(RedesSocialesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lee el estado y cambia un interruptor', () => {
    servicio.leer().subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales') && r.method === 'GET').flush({});
    servicio.cambiarInterruptor({ red: 'facebook', que: 'ia', encendido: true }).subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/redes-sociales/interruptores') && r.method === 'PUT');
    expect(peticion.request.body).toEqual({ red: 'facebook', que: 'ia', encendido: true });
    peticion.flush({});
  });

  it('crea, edita y borra reglas (el id va codificado)', () => {
    servicio.crearRegla(ENTRADA).subscribe();
    const crear = http.expectOne(r => r.url.endsWith('/redes-sociales/reglas') && r.method === 'POST');
    expect(crear.request.body).toEqual(ENTRADA);
    crear.flush({});
    servicio.editarRegla('a/b', ENTRADA).subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales/reglas/a%2Fb') && r.method === 'PUT').flush({});
    servicio.borrarRegla('r-1').subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales/reglas/r-1') && r.method === 'DELETE').flush({});
  });

  it('enciende, duplica, simula y lee publicaciones', () => {
    servicio.activarRegla('r-1', true).subscribe();
    const activar = http.expectOne(r => r.url.endsWith('/redes-sociales/reglas/r-1/activa') && r.method === 'PUT');
    expect(activar.request.body).toEqual({ activa: true });
    activar.flush({});
    servicio.duplicarRegla('r-1').subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales/reglas/r-1/duplicar') && r.method === 'POST').flush({});
    servicio.simular({ red: 'instagram', cuenta: null, publicacion: null, texto: 'precio?' }).subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales/simular') && r.method === 'POST').flush({});
    servicio.publicaciones('123').subscribe();
    http.expectOne(r => r.url.endsWith('/redes-sociales/publicaciones?cuenta=123') && r.method === 'GET').flush([]);
  });
});
