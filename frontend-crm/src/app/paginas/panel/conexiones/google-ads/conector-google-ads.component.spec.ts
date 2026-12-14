import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import type { CodigoPermiso, LineaWhatsapp, VistaConectorGoogleAds } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ConectoresService } from '../conectores.service';
import { ConectorGoogleAdsComponent } from './conector-google-ads.component';

/**
 * Google Ads en «Conexiones»: lo que se pega (ID de cliente, acciones) viaja solo si cambió; el interruptor pide
 * confirmar al encender y al apagar (apagar en rojo); cada línea de WhatsApp tiene su interruptor; lo enviado en 30 días
 * se ve en barras. Datos inventados.
 */

function vista(extra: Partial<VistaConectorGoogleAds> = {}, datos: Partial<VistaConectorGoogleAds['datos']> = {}): VistaConectorGoogleAds {
  return {
    servicio: 'google_ads',
    estado: 'apagado',
    resumen: 'Apagada: no se envía nada a Google Ads. Los datos están guardados y probados.',
    encendido: false,
    origen: 'panel',
    faltan: [],
    ultimaPrueba: { ok: true, mensaje: 'Funciona.', en: '2026-11-28T15:00:00.000Z' },
    actualizadoEn: null,
    actualizadoPor: null,
    ...extra,
    datos: {
      idCliente: '123-456-7890',
      acciones: { lead_calificado: null, asesoria_agendada: '222', asesoria_asistida: null, compra: null },
      cuentaServicio: { guardada: true, correo: 'conversiones@ejemplo.iam.gserviceaccount.com' },
      lineasApagadas: [],
      envios: [{ evento: 'asesoria_agendada', enviados: 8, pendientes: 0, omitidos: 2, fallidos: 1 }],
      ultimoFallo: null,
      enviosReales: false,
      ...datos,
    },
  };
}

const LINEAS = [{ bandejaId: 4, nombre: 'Línea principal [EJEMPLO]', numero: '+57 300 000 0000' }] as unknown as LineaWhatsapp[];

describe('Google Ads en «Conexiones»', () => {
  let servicio: { vista: jasmine.Spy; guardar: jasmine.Spy; probar: jasmine.Spy; lineaGoogleAds: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };
  let raiz: HTMLElement;
  let detectar: () => void;

  async function montar(inicial: VistaConectorGoogleAds): Promise<ComponentFixture<ConectorGoogleAdsComponent>> {
    servicio = {
      vista: jasmine.createSpy('vista').and.returnValue(of(inicial)),
      guardar: jasmine.createSpy('guardar').and.returnValue(of(inicial)),
      probar: jasmine.createSpy('probar').and.returnValue(of(inicial)),
      lineaGoogleAds: jasmine.createSpy('lineaGoogleAds').and.returnValue(of(vista({}, { lineasApagadas: [4] }))),
    };
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
    await TestBed.configureTestingModule({
      imports: [ConectorGoogleAdsComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ConectoresService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => p === 'conexiones:administrar' } },
      ],
    }).compileComponents();
    TestBed.overrideProvider(MatDialog, { useValue: dialogo });
    const fixture = TestBed.createComponent(ConectorGoogleAdsComponent);
    fixture.componentRef.setInput('lineas', LINEAS);
    fixture.detectChanges();
    raiz = fixture.nativeElement as HTMLElement;
    detectar = () => fixture.detectChanges();
    return fixture;
  }

  const una = (p: string) => raiz.querySelector<HTMLElement>(`[data-prueba="${p}"]`);

  it('encender y apagar piden confirmar; apagar va en rojo', async () => {
    await montar(vista());
    una('interruptor')!.click();
    expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeFalsy();
    expect(servicio.guardar).toHaveBeenCalledWith('google_ads', { encendido: true });

    TestBed.resetTestingModule();
    await montar(vista({ encendido: true, estado: 'conectado' }));
    una('interruptor')!.click();
    const datos = dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('no sale');
    expect(servicio.guardar).toHaveBeenCalledWith('google_ads', { encendido: false });
  });

  it('solo viaja lo que cambió; el archivo no se muestra; la línea tiene su interruptor; las cifras van en barras', async () => {
    await montar(vista());
    una('fc-abrir')!.click();
    detectar();
    expect(una('ga-cuenta-guardada')).not.toBeNull();
    expect(raiz.textContent).toContain('conversiones@ejemplo.iam.gserviceaccount.com');
    const compra = raiz.querySelector<HTMLInputElement>('[data-campo="accion-compra"]')!;
    compra.value = 'https://ads.google.com/aw/conversions/detail?ctId=444';
    compra.dispatchEvent(new Event('input'));
    detectar();
    raiz.querySelector<HTMLButtonElement>('[data-guardar]')!.click();
    expect(servicio.guardar).toHaveBeenCalledWith('google_ads', { acciones: { compra: '444' } });

    const linea = una('ga-linea')!;
    linea.querySelector<HTMLButtonElement>('[data-prueba="interruptor"]')!.click();
    expect(servicio.lineaGoogleAds).toHaveBeenCalledWith(4, false);

    expect(raiz.querySelectorAll('[data-prueba="ga-envio"]').length).toBe(1);
    expect(una('ga-envio')!.textContent).toContain('8 enviados');
  });
});
