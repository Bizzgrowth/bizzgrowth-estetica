import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { AjustesIndicadoresVista, IndicadoresGestionVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { confirmacionAjustes } from './ajustes-indicadores.component';
import { IndicadoresGestionComponent, cifrasIndicadores, pasosRecorrido } from './indicadores-gestion.component';
import { IndicadoresGestionService } from './indicadores-gestion.service';

/** «Indicadores de gestión» en Supervisión: cifras, embudo, definiciones y los ajustes con sus confirmaciones. Datos inventados. */

const VISTA: IndicadoresGestionVista = {
  dias: 90,
  desde: '2026-09-17',
  hasta: '2026-12-15',
  diasDesercion: 60,
  masFrecuente: { nombre: 'Consultoría', veces: 3 },
  primeraSesion: { cumplen: 2, base: 4, porcentaje: 50 },
  desercion: { cumplen: 1, base: 3, porcentaje: 33.3 },
  aceptacionOrdenes: { cumplen: 4, base: 5, porcentaje: 80 },
  itemsRealizados: { cumplen: 3, base: 8, porcentaje: 37.5 },
  servicios: [
    { id: 't', nombre: 'Consultoría', realizadosPeriodo: 3, items: { cumplen: 2, base: 2, porcentaje: 100 } },
    { id: 'a', nombre: 'Ácido', realizadosPeriodo: 0, items: { cumplen: 0, base: 3, porcentaje: 0 } },
  ],
  recorrido: [
    { paso: 'asesorías', cantidad: 5 },
    { paso: 'asistieron', cantidad: 4 },
    { paso: 'con_orden', cantidad: 4 },
    { paso: 'con_pago', cantidad: 3 },
    { paso: 'con_realizado', cantidad: 2 },
  ],
  calculadoEn: '2026-12-15T17:00:00.000Z',
};

const AJUSTES: AjustesIndicadoresVista = {
  diasDesercion: 60,
  reporte: { activo: true, dia: 1, hora: 7, destinatarios: ['a@ejemplo.test', 'b@ejemplo.test'], maximo: 10, actualizadoPor: 'Gestión', actualizadoEn: '2026-12-01T15:00:00.000Z', ultimoEnvio: null },
};

describe('Indicadores de gestión', () => {
  it('las cifras dicen el valor y de cuántos sale; sin base, un guion', () => {
    const c = Object.fromEntries(cifrasIndicadores(VISTA).map(x => [x.clave, [x.valor, x.detalle]]));
    expect(c['mas_frecuente']).toEqual(['Consultoría', '3 veces realizado']);
    expect(c['primera_sesion']).toEqual(['50 %', '2 de 4 asesorías con asistencia']);
    expect(c['desercion']).toEqual(['33,3 %', '1 de 3 órdenes empezadas']);
    const vacia = cifrasIndicadores({ ...VISTA, masFrecuente: null, aceptacionOrdenes: { cumplen: 0, base: 0, porcentaje: null } });
    expect(vacia.find(x => x.clave === 'aceptacion_ordenes')?.valor).toBe('—');
    expect(vacia.find(x => x.clave === 'mas_frecuente')?.detalle).toBe('Ninguno realizado en el periodo');
  });

  it('el embudo mide contra el primer paso y dice el % frente al anterior', () => {
    const p = pasosRecorrido(VISTA);
    expect(p.map(x => x.ancho)).toEqual([100, 80, 80, 60, 40]);
    expect(p.map(x => x.frenteAnterior)).toEqual(['', '80 % del anterior', '100 % del anterior', '75 % del anterior', '66,7 % del anterior']);
  });

  it('encender pide confirmar; apagar y quitar correos piden confirmar en rojo; cambiar la hora no', () => {
    const r = { activo: true, dia: 1 as const, hora: 7, destinatarios: ['a@ejemplo.test', 'b@ejemplo.test'] };
    expect(confirmacionAjustes({ ...r, activo: false }, r)?.destructivo).toBeFalsy();
    expect(confirmacionAjustes({ ...r, activo: false }, r)?.titulo).toBe('Encender el resumen semanal');
    expect(confirmacionAjustes(r, { ...r, activo: false })?.destructivo).toBeTrue();
    const quitar = confirmacionAjustes(r, { ...r, destinatarios: ['a@ejemplo.test'] });
    expect([quitar?.destructivo, quitar?.detalle]).toEqual([true, 'b@ejemplo.test']);
    expect(confirmacionAjustes(r, { ...r, hora: 9 })).toBeNull();
  });

  describe('en pantalla', () => {
    let fixture: ComponentFixture<IndicadoresGestionComponent>;
    let dialogo: { open: jasmine.Spy };
    let guardar: jasmine.Spy;

    beforeEach(async () => {
      dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
      guardar = jasmine.createSpy('guardarAjustes').and.callFake(() => of(AJUSTES));
      await TestBed.configureTestingModule({
        imports: [IndicadoresGestionComponent],
        providers: [
          provideNoopAnimations(),
          { provide: IndicadoresGestionService, useValue: { leer: () => of(VISTA), ajustes: () => of(AJUSTES), guardarAjustes: guardar } },
          {
            provide: SesionService,
            useValue: {
              puede: () => true,
              soloLectura: () => false,
              usuario: signal({ id: 'u-1', permisos: ['panel:ejecutivo'] }),
              cuentaActiva: signal(null),
              cuentaId: () => null,
            },
          },
          { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
        ],
      })
        .overrideProvider(MatDialog, { useValue: dialogo })
        .compileComponents();
      fixture = TestBed.createComponent(IndicadoresGestionComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    });

    const raiz = () => fixture.nativeElement as HTMLElement;

    it('pinta las cinco cifras, el embudo, los servicios y las seis definiciones', () => {
      expect(raiz().querySelectorAll('[data-ic-cifra]').length).toBe(5);
      expect(raiz().querySelector('[data-ic-cifra="mas_frecuente"] .ic__cifra-valor')?.textContent?.trim()).toBe('Consultoría');
      expect(raiz().querySelectorAll('[data-ic-definicion]').length).toBe(6);
      expect(raiz().querySelector('[data-ic-definicion="desercion"]')?.textContent).toContain('más de 60 días');
      expect(raiz().querySelector('[data-ic-definiciones]')?.textContent).toContain('Todas cuentan del');
      expect(raiz().querySelectorAll('[data-ic-paso]').length).toBe(5);
      expect(raiz().querySelectorAll('[data-ic-proc]').length).toBe(2);
      expect(raiz().textContent).not.toMatch(/demostraci|D-\d|HU-/);
    });

    it('quitar un correo abre la confirmación y, al aceptar, guarda la lista nueva', async () => {
      const detalles = raiz().querySelector('[data-ajustes-indicadores]') as HTMLDetailsElement;
      detalles.open = true;
      detalles.dispatchEvent(new Event('toggle'));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const area = raiz().querySelector('[data-aj-correos]') as HTMLTextAreaElement;
      area.value = 'a@ejemplo.test';
      area.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      (raiz().querySelector('[data-aj-guardar]') as HTMLButtonElement).click();
      expect(dialogo.open).toHaveBeenCalledTimes(1);
      expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeTrue();
      expect(guardar).toHaveBeenCalledOnceWith({ diasDesercion: 60, reporte: { activo: true, dia: 1, hora: 7, destinatarios: ['a@ejemplo.test'] } });
    });
  });
});
