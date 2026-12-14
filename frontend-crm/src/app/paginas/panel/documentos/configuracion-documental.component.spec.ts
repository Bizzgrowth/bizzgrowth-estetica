import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { Route } from '@angular/router';
import type { MatrizDocumental, ProgresoLecturaTexto } from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { CADA_PROGRESO_MS, ConfiguracionDocumentalComponent } from './configuracion-documental.component';
import { of } from 'rxjs';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * «Configuración documental» (`documento:administrar`): qué categorías ve cada rol y correr las alarmas.
 * Es un módulo aparte de «Documentos y vencimientos». Datos de ejemplo.
 */

const MATRIZ: MatrizDocumental = {
  roles: [
    { codigo: 'AUXILIAR', nombre: 'Auxiliar' },
    { codigo: 'RECEPCION', nombre: 'Recepción' },
  ],
  categorias: [
    { codigo: 'camara_comercio', nombre: 'Cámara de comercio', negocio: false, sensible: false, exigeVencimiento: true, criticidadDefecto: 'alto' },
  ],
  asignaciones: [{ rol: 'AUXILIAR', categoria: 'camara_comercio' }],
};

const PROGRESO: ProgresoLecturaTexto = { total: 5, sinLeer: 3, enCola: 0, leidos: 1, sinTexto: 1, errores: 0, reservados: 0 };

describe('ConfiguracionDocumentalComponent (E-P7)', () => {
  let fixture: ComponentFixture<ConfiguracionDocumentalComponent>;
  let http: HttpTestingController;
  let exito: jasmine.Spy;

  async function montar(progreso: ProgresoLecturaTexto = PROGRESO): Promise<void> {
    exito = jasmine.createSpy('exito');
    await TestBed.configureTestingModule({
      imports: [ConfiguracionDocumentalComponent],
      providers: [
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito, error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ConfiguracionDocumentalComponent);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/documentos/matriz') && r.method === 'GET').flush(MATRIZ);
    http.expectOne(r => r.url.endsWith('/documentos/texto') && r.method === 'GET').flush(progreso);
    fixture.detectChanges();
  }

  afterEach(() => http?.verify());

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;

  it('marcar una casilla habilita guardar y manda la matriz completa', async () => {
    await montar();
    const guardar = raiz().querySelector<HTMLButtonElement>('[data-guardar-matriz]')!;
    expect(guardar.disabled).toBeTrue();
    const casilla = raiz().querySelector<HTMLInputElement>('[data-acceso="RECEPCION|camara_comercio"]')!;
    casilla.checked = true;
    casilla.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(guardar.disabled).toBeFalse();
    guardar.click();
    const put = http.expectOne(r => r.url.endsWith('/documentos/matriz') && r.method === 'PUT');
    expect((put.request.body as { asignaciones: unknown[] }).asignaciones).toEqual(
      jasmine.arrayWithExactContents([
        { rol: 'AUXILIAR', categoria: 'camara_comercio' },
        { rol: 'RECEPCION', categoria: 'camara_comercio' },
      ]),
    );
    put.flush({ ...MATRIZ, asignaciones: put.request.body.asignaciones });
    expect(exito).toHaveBeenCalled();
  });

  it('«Correr alarmas ahora» las corre y muestra el resultado', async () => {
    await montar();
    raiz().querySelector<HTMLButtonElement>('[data-correr-alarmas]')!.click();
    http
      .expectOne(r => r.url.endsWith('/documentos/alarmas/ejecutar'))
      .flush({ estado: 'hecha', vencimientos: 1, avisos: 1, escalamientos: 0, incidentes: 0, chatwoot: { enviadas: 0, fallidas: 0 } });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-resultado-alarmas]')?.textContent).toContain('1 avisos');
  });

  it('«Leer el texto de los documentos ya subidos» los pone en la cola y sigue el progreso hasta terminar', fakeAsync(() => {
    void montar();
    flushMicrotasks();
    const boton = raiz().querySelector<HTMLButtonElement>('[data-leer-texto]')!;
    expect(boton.disabled).toBeFalse();
    expect(raiz().querySelector('[data-progreso-texto]')?.textContent).toContain('Sin leer: 3');
    boton.click();
    http
      .expectOne(r => r.url.endsWith('/documentos/texto/leer') && r.method === 'POST')
      .flush({ pedidos: 3, progreso: { ...PROGRESO, sinLeer: 0, enCola: 3 } });
    expect(exito).toHaveBeenCalledWith('Leyendo el texto de 3 documentos.');
    http.expectOne(r => r.url.endsWith('/documentos/texto')).flush({ ...PROGRESO, sinLeer: 0, enCola: 2, leidos: 2 });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-progreso-texto]')?.textContent).toContain('Leyendo: faltan 2 de 5.');
    expect(boton.disabled).toBeTrue();
    tick(CADA_PROGRESO_MS);
    http.expectOne(r => r.url.endsWith('/documentos/texto')).flush({ ...PROGRESO, sinLeer: 0, enCola: 0, leidos: 3, sinTexto: 2 });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-progreso-texto]')?.textContent).toContain('5 de 5 revisados.');
    expect(raiz().querySelector('[data-progreso-texto]')?.textContent).toContain('Sin texto legible: 2');
    tick(CADA_PROGRESO_MS);
    http.verify();
  }));

  it('sin nada por leer, el botón queda apagado', async () => {
    await montar({ total: 2, sinLeer: 0, enCola: 0, leidos: 2, sinTexto: 0, errores: 0, reservados: 0 });
    expect(raiz().querySelector<HTMLButtonElement>('[data-leer-texto]')!.disabled).toBeTrue();
  });

  it('su ruta pide el permiso del módulo', () => {
    const panel = routes.find((r: Route) => r.path === 'panel')!;
    const ruta = panel.children!.find(r => r.path === 'documentos/configuracion');
    expect(ruta?.canActivate?.length).toBe(1);
  });
});
