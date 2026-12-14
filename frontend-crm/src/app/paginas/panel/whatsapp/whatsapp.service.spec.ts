import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { DestroyRef, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import type { EstadoSincronizacionVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { ApiService } from '../../../core/shared/services/api.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SONDEO_PANEL_MS, WhatsappService } from './whatsapp.service';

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

const estado = (version: number) => ({ version }) as EstadoSincronizacionVista;

/**
 * El vigilante de Chatwoot (`cambios()`): una consulta ligera de la versión
 * cada 15 s, con las reglas del refresco automático (pestaña visible, sin
 * diálogo, sin consultas encimadas, espera doble tras errores). Al cambiar la
 * versión invalida `conversaciones` en la caché y avisa a quien escucha.
 */
describe('WhatsappService.cambios() · vigilante de Chatwoot', () => {
  let servicio: WhatsappService;
  let atencion: AtencionFalsa;
  let invalidar: jasmine.Spy;
  let consultar: jasmine.Spy;

  beforeEach(() => {
    atencion = new AtencionFalsa();
    invalidar = jasmine.createSpy('invalidar');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ApiService, useValue: {} },
        { provide: SesionService, useValue: {} },
        { provide: AtencionPagina, useValue: atencion },
        { provide: AlmacenDatos, useValue: { invalidar } },
      ],
    });
    servicio = TestBed.inject(WhatsappService);
    consultar = spyOn(servicio, 'estado').and.returnValue(of(estado(1)));
  });

  /** Una pantalla que escucha; `destruir` es cerrarla (y deja de sondear si era la última). */
  function escuchar(): { avisos: number[]; destruir: () => void } {
    const pantalla = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const avisos: number[] = [];
    servicio.cambios(pantalla.get(DestroyRef)).subscribe(v => avisos.push(v));
    return { avisos, destruir: () => pantalla.destroy() };
  }

  it('no avisa al empezar; al subir la versión invalida `conversaciones` y avisa', fakeAsync(() => {
    const pantalla = escuchar();
    expect(consultar).toHaveBeenCalledTimes(1);
    expect(pantalla.avisos).toEqual([]);
    consultar.and.returnValue(of(estado(2)));
    tick(SONDEO_PANEL_MS);
    expect(invalidar).toHaveBeenCalledOnceWith('conversaciones');
    expect(pantalla.avisos).toEqual([2]);
    pantalla.destruir();
    tick(SONDEO_PANEL_MS * 4);
    expect(consultar).toHaveBeenCalledTimes(2);
  }));

  it('dos pantallas a la vez comparten un solo sondeo', fakeAsync(() => {
    const lista = escuchar();
    const ficha = escuchar();
    tick(SONDEO_PANEL_MS);
    expect(consultar).toHaveBeenCalledTimes(2);
    lista.destruir();
    ficha.destruir();
  }));

  it('con la pestaña oculta no consulta; al volver, sí', fakeAsync(() => {
    const pantalla = escuchar();
    atencion.ocultar();
    tick(SONDEO_PANEL_MS * 10);
    expect(consultar).toHaveBeenCalledTimes(1);
    atencion.mostrar();
    expect(consultar).toHaveBeenCalledTimes(2);
    pantalla.destruir();
  }));

  it('tras un error espera el doble antes de volver a consultar', fakeAsync(() => {
    consultar.and.returnValue(throwError(() => new Error('caído')));
    const pantalla = escuchar();
    tick(SONDEO_PANEL_MS * 2 - 1);
    expect(consultar).toHaveBeenCalledTimes(1);
    tick(1);
    expect(consultar).toHaveBeenCalledTimes(2);
    pantalla.destruir();
  }));
});
