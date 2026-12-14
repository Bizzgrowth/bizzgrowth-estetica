import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ApiService } from './api.service';
import { AgenteService } from './agente.service';

/**
 * La clave del modelo de lenguaje vive solo en el servidor: el servicio del panel
 * no tiene por dónde pedirla ni enviarla.
 */

/** Lo que delataría un campo, un método o una ruta de la clave del modelo. */
const DE_CLAVE = /llm|clave|credencial|proveedor|modelo|api.?key|secret/i;

describe('AgenteService (sin clave del modelo)', () => {
  it('expone solo la configuración, las reglas y las guardas: ningún método de clave', () => {
    expect(Object.getOwnPropertyNames(AgenteService.prototype).sort()).toEqual(
      [
        'constructor',
        'crearRegla',
        'editarGuarda',
        'editarRegla',
        'eliminarRegla',
        'guardar',
        'historial',
        'obtener',
        'probar',
        'reglas',
      ].sort(),
    );
  });

  it('ninguna de sus llamadas va a una ruta de clave o de modelo', () => {
    const rutas: string[] = [];
    const registrar = (ruta: string) => {
      rutas.push(ruta);
      return of(null);
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiService,
          useValue: { get: registrar, post: registrar, patch: registrar, put: registrar, delete: registrar },
        },
      ],
    });
    const servicio = TestBed.inject(AgenteService);
    servicio.obtener();
    servicio.guardar({});
    servicio.historial();
    servicio.reglas();
    servicio.crearRegla('Una regla de prueba.');
    servicio.editarRegla('r-1', { activa: false });
    servicio.eliminarRegla('r-1');
    servicio.editarGuarda('g-1', { escala: true });
    servicio.probar('hola');

    expect(rutas.length).toBe(9);
    expect(rutas.every(ruta => ruta.startsWith('agente-ia'))).toBeTrue();
    expect(rutas.filter(ruta => DE_CLAVE.test(ruta))).toEqual([]);
  });
});
