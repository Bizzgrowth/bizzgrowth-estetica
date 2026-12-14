import { EnvironmentInjector, createEnvironmentInjector, runInInjectionContext } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { AtencionPagina } from '../../core/shared/datos/atencion-pagina.service';
import { INTERVALO_MS } from '../../core/shared/datos/recurso';
import { refrescoAutomatico, type OpcionesRefrescoAutomatico, type RefrescoAutomatico } from './refresco-automatico';

/** La pestaña y los diálogos, manejados desde la prueba en vez de desde `document`. */
class AtencionFalsa {
  visibleAhora = true;
  dialogo = false;
  private readonly volver = new Subject<void>();
  readonly alVolver = this.volver.asObservable();
  visible(): boolean {
    return this.visibleAhora;
  }
  dialogoAbierto(): boolean {
    return this.dialogo;
  }
  ocultar(): void {
    this.visibleAhora = false;
  }
  mostrar(): void {
    this.visibleAhora = true;
    this.volver.next();
  }
}

/**
 * El refresco de las páginas que viven dentro de Chatwoot (sin usuario cargado,
 * así que sin la caché de `recurso()`): las mismas reglas, sin caché. Cada 60 s
 * con la pestaña visible, nada con un diálogo abierto ni mientras la página
 * pida pausa, espera doble tras cada error y nada tras destruirse.
 */
describe('refrescoAutomatico() · páginas dentro de Chatwoot', () => {
  let atencion: AtencionFalsa;
  let refrescar: jasmine.Spy;
  let inyector: EnvironmentInjector;

  beforeEach(() => {
    atencion = new AtencionFalsa();
    refrescar = jasmine.createSpy('refrescar');
    TestBed.configureTestingModule({ providers: [{ provide: AtencionPagina, useValue: atencion }] });
  });

  /** Lo crea como lo haría una página; la primera carga ya terminó bien. */
  function crear(opciones?: OpcionesRefrescoAutomatico): RefrescoAutomatico {
    inyector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const control = runInInjectionContext(inyector, () => refrescoAutomatico(refrescar, opciones));
    control.empezo();
    control.termino(true);
    return control;
  }

  it('pide cada 60 s y nunca lanza uno encima de una carga en curso', fakeAsync(() => {
    const control = crear();
    tick(INTERVALO_MS - 1);
    expect(refrescar).not.toHaveBeenCalled();
    tick(1);
    expect(refrescar).toHaveBeenCalledTimes(1);
    // La página empieza a cargar y tarda: no hay otro refresco hasta que termine.
    control.empezo();
    tick(INTERVALO_MS * 3);
    expect(refrescar).toHaveBeenCalledTimes(1);
    control.termino(true);
    tick(INTERVALO_MS);
    expect(refrescar).toHaveBeenCalledTimes(2);
    inyector.destroy();
  }));

  it('tras cada error espera el doble (2 min, 4 min…) y vuelve a 60 s al acertar', fakeAsync(() => {
    const control = crear();
    tick(INTERVALO_MS);
    control.empezo();
    control.termino(false);
    tick(INTERVALO_MS * 2 - 1);
    expect(refrescar).toHaveBeenCalledTimes(1);
    tick(1);
    expect(refrescar).toHaveBeenCalledTimes(2);
    control.empezo();
    control.termino(false);
    tick(INTERVALO_MS * 4);
    expect(refrescar).toHaveBeenCalledTimes(3);
    control.empezo();
    control.termino(true);
    tick(INTERVALO_MS);
    expect(refrescar).toHaveBeenCalledTimes(4);
    inyector.destroy();
  }));

  it('con la pestaña oculta no pide; al volver a ella pide si lo que hay ya no es reciente', fakeAsync(() => {
    crear();
    atencion.ocultar();
    tick(INTERVALO_MS * 5);
    expect(refrescar).not.toHaveBeenCalled();
    atencion.mostrar();
    expect(refrescar).toHaveBeenCalledTimes(1);
    inyector.destroy();
  }));

  it('con un diálogo abierto o con la página en pausa espera otro intervalo', fakeAsync(() => {
    let pausa = true;
    crear({ pausar: () => pausa });
    tick(INTERVALO_MS * 2);
    expect(refrescar).not.toHaveBeenCalled();
    pausa = false;
    atencion.dialogo = true;
    tick(INTERVALO_MS);
    expect(refrescar).not.toHaveBeenCalled();
    atencion.dialogo = false;
    tick(INTERVALO_MS);
    expect(refrescar).toHaveBeenCalledTimes(1);
    inyector.destroy();
  }));

  it('detenida (p. ej. sin sesión) o destruida la página, no pide más', fakeAsync(() => {
    const control = crear();
    control.detener();
    tick(INTERVALO_MS * 3);
    atencion.ocultar();
    atencion.mostrar();
    expect(refrescar).not.toHaveBeenCalled();
    control.termino(true);
    inyector.destroy();
    tick(INTERVALO_MS * 3);
    control.termino(true);
    tick(INTERVALO_MS * 3);
    expect(refrescar).not.toHaveBeenCalled();
  }));
});
