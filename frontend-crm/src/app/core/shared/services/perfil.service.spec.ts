import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PerfilService } from './perfil.service';

/**
 * Foto de perfil (066): poner es `POST /api/perfil/foto` con `{ foto }` y
 * quitar es `DELETE /api/perfil/foto` sin cuerpo. Las dos devuelven el perfil.
 * La «foto» es un data URL inventado.
 */
describe('PerfilService · foto de perfil', () => {
  let servicio: PerfilService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    servicio = TestBed.inject(PerfilService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('cambiarFoto manda el data URL por POST a perfil/foto', () => {
    const foto = 'data:image/webp;base64,UklGRg==';
    servicio.cambiarFoto(foto).subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/api/perfil/foto'));
    expect(peticion.request.method).toBe('POST');
    expect(peticion.request.body).toEqual({ foto });
    peticion.flush({});
  });

  it('quitarFoto es un DELETE a perfil/foto', () => {
    servicio.quitarFoto().subscribe();
    const peticion = http.expectOne(r => r.url.endsWith('/api/perfil/foto'));
    expect(peticion.request.method).toBe('DELETE');
    peticion.flush({});
  });
});
