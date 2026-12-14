import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import type { CodigoPermiso, VistaConectorMercadoPago } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ConectoresService } from '../conectores.service';
import { ConectorMercadoPagoComponent } from './conector-mercadopago.component';

/**
 * Mercado Pago en «Conexiones»: sin datos, «Sin conectar» y los enlaces son de prueba; el Access Token y la clave de los
 * avisos solo se escriben (guardar pide el código y después prueba); la dirección de avisos se copia; el interruptor
 * solo enciende con una prueba buena; «Desconectar» pide confirmar. Datos inventados.
 */

const TOKEN = 'APP_USR-0000000000000000-000000-ejemploejemploejemplo-1234';
const CLAVE = 'clave-de-avisos-de-ejemplo-5678';

function vista(extra: Partial<VistaConectorMercadoPago> = {}, datos: Partial<VistaConectorMercadoPago['datos']> = {}): VistaConectorMercadoPago {
  return {
    servicio: 'mercadopago',
    estado: 'pendiente',
    resumen: 'Cobros con enlace de pago. Hoy los enlaces son de prueba: no se cobra nada de verdad.',
    encendido: false,
    origen: 'ninguno',
    faltan: ['El Access Token', 'La clave secreta de los avisos'],
    ultimaPrueba: null,
    actualizadoEn: null,
    actualizadoPor: null,
    ...extra,
    datos: {
      tokenGuardado: false,
      huellaToken: null,
      claveAvisosGuardada: false,
      huellaClaveAvisos: null,
      direccionAvisos: 'https://crm.ejemplo.invalid/api/webhooks/mercadopago',
      cobrosReales: false,
      ...datos,
    },
  };
}

describe('Mercado Pago en «Conexiones»', () => {
  let servicio: { vista: jasmine.Spy; guardar: jasmine.Spy; probar: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };
  let raiz: HTMLElement;
  let detectar: () => void;

  async function montar(inicial: VistaConectorMercadoPago, permisos: CodigoPermiso[] = ['conexiones:administrar']): Promise<ComponentFixture<ConectorMercadoPagoComponent>> {
    servicio = {
      vista: jasmine.createSpy('vista').and.returnValue(of(inicial)),
      guardar: jasmine.createSpy('guardar'),
      probar: jasmine.createSpy('probar').and.returnValue(of(inicial)),
    };
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
    await TestBed.configureTestingModule({
      imports: [ConectorMercadoPagoComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ConectoresService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p) } },
      ],
    }).compileComponents();
    TestBed.overrideProvider(MatDialog, { useValue: dialogo });
    const fixture = TestBed.createComponent(ConectorMercadoPagoComponent);
    fixture.detectChanges();
    raiz = fixture.nativeElement as HTMLElement;
    detectar = () => fixture.detectChanges();
    return fixture;
  }

  const una = (p: string) => raiz.querySelector<HTMLElement>(`[data-prueba="${p}"]`);
  const campo = (nombre: string) => raiz.querySelector<HTMLInputElement>(`[data-campo="${nombre}"]`);
  function escribir(nombre: string, valor: string): void {
    const c = campo(nombre)!;
    c.value = valor;
    c.dispatchEvent(new Event('input'));
    detectar();
  }

  it('sin el permiso de «Conexiones» no se dibuja ni llama a la API', async () => {
    await montar(vista(), ['ia:gestionar']);
    expect(raiz.querySelector('[data-conector]')).toBeNull();
    expect(servicio.vista).not.toHaveBeenCalled();
  });

  it('sin datos: «Sin conectar», dice que los enlaces son de prueba y no deja encender', async () => {
    await montar(vista());
    expect(servicio.vista).toHaveBeenCalledWith('mercadopago');
    expect(una('fc-estado')?.textContent?.trim()).toContain('Sin conectar');
    expect(raiz.textContent).toContain('de prueba');
    expect(raiz.textContent).not.toMatch(/simulad|adaptador|\bD-\d|anexo/i);
    expect((una('interruptor') as HTMLButtonElement).disabled).toBeTrue();
    expect(una('interruptor-razon')?.textContent).toContain('Primero guarda la clave de acceso');
  });

  it('pide el código, guarda los dos secretos, prueba y no los vuelve a mostrar; la dirección de avisos se ve', async () => {
    const f = await montar(vista());
    una('fc-abrir')!.click();
    detectar();
    expect(una('mp-direccion')?.textContent).toContain('https://crm.ejemplo.invalid/api/webhooks/mercadopago');
    expect(una('mp-copiar')).not.toBeNull();
    escribir('accessToken', `  ${TOKEN} `);
    escribir('claveAvisos', CLAVE);
    expect(raiz.querySelector<HTMLButtonElement>('[data-guardar]')!.disabled).toBeTrue();
    escribir('codigo-seguridad', '123456');
    const guardada = vista({ estado: 'apagado' }, { tokenGuardado: true, huellaToken: '1234', claveAvisosGuardada: true, huellaClaveAvisos: '5678' });
    servicio.guardar.and.returnValue(of(guardada));
    servicio.probar.and.returnValue(of(guardada));
    raiz.querySelector<HTMLButtonElement>('[data-guardar]')!.click();
    detectar();
    expect(servicio.guardar).toHaveBeenCalledWith('mercadopago', { codigoSegundoFactor: '123456', accessToken: TOKEN, claveAvisos: CLAVE });
    expect(f.componentInstance.token()).toBe('');
    expect(f.componentInstance.claveAvisos()).toBe('');
    expect(servicio.probar).toHaveBeenCalledWith('mercadopago');
    expect(raiz.textContent).toContain('••••1234');
    expect(raiz.textContent).not.toContain(TOKEN);
  });

  it('sin la dirección pública lo dice en palabras simples y no ofrece copiar', async () => {
    await montar(vista({}, { direccionAvisos: null }));
    una('fc-abrir')!.click();
    detectar();
    expect(una('mp-direccion')?.textContent).toContain('falta configurar la dirección web del CRM');
    expect(una('mp-copiar')).toBeNull();
  });

  it('el interruptor solo enciende con la prueba buena; «Desconectar» pide confirmar y borra los dos datos', async () => {
    const lista = vista(
      { estado: 'apagado', ultimaPrueba: { ok: true, mensaje: 'Funciona.', en: '2026-11-27T15:00:00.000Z' } },
      { tokenGuardado: true, huellaToken: '1234', claveAvisosGuardada: true, huellaClaveAvisos: '5678' },
    );
    await montar(lista);
    const interruptor = una('interruptor') as HTMLButtonElement;
    expect(interruptor.disabled).toBeFalse();
    servicio.guardar.and.returnValue(of({ ...lista, encendido: true, estado: 'conectado' }));
    interruptor.click();
    detectar();
    expect(servicio.guardar).toHaveBeenCalledWith('mercadopago', { encendido: true });
    expect(dialogo.open).withContext('encender no pide confirmar').not.toHaveBeenCalled();
    // Apagar sí: overlay rojo que dice que los enlaces vuelven a ser de prueba; cancelado, no se guarda nada.
    dialogo.open.and.returnValue({ afterClosed: () => of(false) });
    servicio.guardar.calls.reset();
    (una('interruptor') as HTMLButtonElement).click();
    detectar();
    const apagar = dialogo.open.calls.mostRecent().args[1].data as { mensaje: string; destructivo: boolean };
    expect(apagar.destructivo).toBeTrue();
    expect(apagar.mensaje).toContain('vuelven a ser de prueba');
    expect(servicio.guardar).not.toHaveBeenCalled();
    dialogo.open.and.returnValue({ afterClosed: () => of(true) });
    una('fc-abrir')!.click();
    detectar();
    una('mp-desconectar')!.click();
    detectar();
    expect((dialogo.open.calls.mostRecent().args[1].data as { destructivo: boolean }).destructivo).toBeTrue();
    expect(servicio.guardar).toHaveBeenCalledWith('mercadopago', { accessToken: null, claveAvisos: null, encendido: false });
  });
});
