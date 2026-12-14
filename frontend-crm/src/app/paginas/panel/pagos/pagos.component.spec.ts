import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService } from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { PagosService, type PagoVista } from '../../../core/shared/services/pagos.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PagosComponent } from './pagos.component';

/** Un archivo del tamaño de un comprobante de verdad (más de 1 KB): uno más chico no se sube. */
const FOTO = 'foto '.repeat(400);

/**
 * Pagos: «Adjuntar comprobante» en la lista para un cobro sin comprobante (o rechazado); un validado no lo ofrece.
 * Adjuntar no valida: solo sube el archivo. Datos [EJEMPLO]; nada sale a la red.
 */

function pago(id: string, estado: PagoVista['estado']): PagoVista {
  return {
    id, clienteId: 'pac-1', citaId: null, ordenId: null, ordenNumero: null, concepto: 'Abono asesoría [EJEMPLO]', montoCop: 80_000, estado, enlacePago: null,
    validadoPor: null, validadoEn: estado === 'validado_humano' ? '2026-11-20T15:00:00.000Z' : null, motivoRechazo: null,
    comprobantes: 0, creadoEn: '2026-11-20T14:00:00.000Z',
  };
}

const RESUMEN = {
  porValidar: { cantidad: 2, montoCop: 300_000 },
  esperandoPago: { cantidad: 1, montoCop: 80_000 },
  rechazados: { cantidad: 0, montoCop: 0 },
  validados: { cantidad: 6, montoCop: 1_200_000 },
  todos: { cantidad: 9, montoCop: 1_580_000 },
  cobradoHoy: { cantidad: 1, montoCop: 150_000 },
  cobradoMes: { cantidad: 4, montoCop: 900_000 },
};

describe('PagosComponent · adjuntar comprobante', () => {
  let fixture: ComponentFixture<PagosComponent>;
  let registrarComprobante: jasmine.Spy;
  let validar: jasmine.Spy;
  let comprobantes: jasmine.Spy;
  let archivoComprobante: jasmine.Spy;

  beforeEach(async () => {
    registrarComprobante = jasmine.createSpy('registrarComprobante').and.returnValue(of(pago('g-1', 'pago_pendiente_validacion')));
    validar = jasmine.createSpy('validar');
    comprobantes = jasmine.createSpy('comprobantes');
    archivoComprobante = jasmine.createSpy('archivoComprobante').and.returnValue(of(new Blob(['%PDF-1.7'], { type: 'application/pdf' })));
    await TestBed.configureTestingModule({
      imports: [PagosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        {
          provide: PagosService,
          useValue: {
            listar: () => of({ items: [pago('g-1', 'iniciado'), pago('g-2', 'validado_humano'), pago('g-3', 'rechazado')], siguienteCursor: null }),
            resumen: () => of(RESUMEN),
            registrarComprobante,
            validar,
            comprobantes,
            archivoComprobante,
          },
        },
        { provide: ClientesService, useValue: { listar: () => of({ items: [], siguienteCursor: null }) } },
        { provide: OrdenesService, useValue: { cartera: () => of({ items: [], totalPendienteCop: 0, totalSaldoCop: 0 }) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        {
          provide: SesionService,
          useValue: { puede: (p: string) => p === 'pago:leer', soloLectura: () => false, usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PagosComponent);
    fixture.componentInstance.cambiarFiltro('todos');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('lo ofrece en los cobros sin comprobante y en los rechazados, no en los validados', () => {
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-adjuntar="g-1"]')).not.toBeNull();
    expect(raiz.querySelector('[data-adjuntar="g-3"]')).not.toBeNull();
    expect(raiz.querySelector('[data-adjuntar="g-2"]')).toBeNull();
  });

  it('sube el archivo en base64 y no valida el pago; un tipo no aceptado o un archivo casi vacío no se sube', async () => {
    const componente = fixture.componentInstance;
    const archivo = new File([FOTO], 'comprobante.png', { type: 'image/png' });
    componente.adjuntar(pago('g-1', 'iniciado'), { target: { files: [archivo], value: 'x' } } as unknown as Event);
    for (let i = 0; i < 50 && registrarComprobante.calls.count() === 0; i++) await new Promise(r => setTimeout(r, 10));
    expect(registrarComprobante).toHaveBeenCalledOnceWith('g-1', { nombreArchivo: 'comprobante.png', tipoMime: 'image/png', contenidoBase64: btoa(FOTO) });
    expect(validar).not.toHaveBeenCalled();

    const texto = new File(['x'], 'nota.txt', { type: 'text/plain' });
    componente.adjuntar(pago('g-3', 'rechazado'), { target: { files: [texto], value: 'x' } } as unknown as Event);
    await new Promise(r => setTimeout(r, 20));
    const casiVacio = new File(['%PDF-1.4'], 'comprobante.pdf', { type: 'application/pdf' });
    componente.adjuntar(pago('g-3', 'rechazado'), { target: { files: [casiVacio], value: 'x' } } as unknown as Event);
    await new Promise(r => setTimeout(r, 20));
    expect(registrarComprobante).toHaveBeenCalledTimes(1);
    // El motivo se queda en la fila (no un aviso que se va solo).
    fixture.detectChanges();
    const aviso = (fixture.nativeElement as HTMLElement).querySelector('[data-error-adjunto="g-3"]');
    expect(aviso?.textContent).toContain('PAGOS.FORM.ARCHIVO_VACIO');
    expect(aviso?.getAttribute('role')).toBe('alert');
  });

  it('el mismo comprobante en otro pago: lo sube y muestra el aviso de la API; el nombre largo va recortado', async () => {
    const notificador = TestBed.inject(NotificadorService) as jasmine.SpyObj<NotificadorService>;
    const aviso = 'Este mismo comprobante ya está en otro pago. Revísalo antes de validar.';
    registrarComprobante.and.returnValue(of({ ...pago('g-1', 'pago_pendiente_validacion'), aviso }));
    const archivo = new File([FOTO], `${'f'.repeat(300)}.png`, { type: 'image/png' });
    fixture.componentInstance.adjuntar(pago('g-1', 'iniciado'), { target: { files: [archivo], value: 'x' } } as unknown as Event);
    for (let i = 0; i < 50 && notificador.aviso.calls.count() === 0; i++) await new Promise(r => setTimeout(r, 10));
    const enviado = registrarComprobante.calls.mostRecent().args[1] as { nombreArchivo: string };
    expect(enviado.nombreArchivo.length).toBe(200);
    expect(enviado.nombreArchivo.endsWith('.png')).toBeTrue();
    expect(notificador.aviso).toHaveBeenCalledTimes(1);
    expect(notificador.aviso.calls.mostRecent().args[0]).toContain(aviso);
    expect(notificador.exito).not.toHaveBeenCalled();
  });

  it('«Ver» abre el último comprobante con archivo en otra pestaña; sin archivo, avisa dónde buscarlo', () => {
    const notificador = TestBed.inject(NotificadorService) as jasmine.SpyObj<NotificadorService>;
    const ventana = { location: { href: '' }, close: jasmine.createSpy('close') };
    spyOn(window, 'open').and.returnValue(ventana as unknown as Window);
    const comprobante = (id: string, disponible: boolean) => ({
      id, nombreArchivo: `${id}.pdf`, tipoMime: 'application/pdf', tamanoBytes: disponible ? 8 : null, disponible, deMercadoPago: false, subidoPor: null, subidoEn: '2026-11-20T14:00:00.000Z',
    });
    comprobantes.and.returnValue(of([comprobante('c-viejo', false), comprobante('c-nuevo', true)]));
    const conComprobante = { ...pago('g-1', 'pago_pendiente_validacion'), comprobantes: 2 };
    fixture.componentInstance.verComprobante(conComprobante);
    expect(archivoComprobante).toHaveBeenCalledOnceWith('g-1', 'c-nuevo');
    expect(ventana.location.href).toMatch(/^blob:/);
    expect(validar).not.toHaveBeenCalled();

    comprobantes.and.returnValue(of([comprobante('c-viejo', false)]));
    fixture.componentInstance.verComprobante(conComprobante);
    expect(ventana.close).toHaveBeenCalled();
    expect(notificador.aviso).toHaveBeenCalledWith('PAGOS.SIN_ARCHIVO');
  });
});

/**
 * Pagos: arriba las cifras (por validar primero, cobrado hoy y este mes, y lo que falta por cobrar solo para quien tiene
 * Órdenes) y «Por cobrar por cliente» en barras: las cinco con más saldo y el resto sumado, no una cascada de nombres.
 * Validar un pago unido a una orden dice qué pasa con su saldo y, si lo supera, lo que queda a favor. Datos [EJEMPLO].
 */
describe('PagosComponent · cifras, barras y orden', () => {
  let fixture: ComponentFixture<PagosComponent>;
  let validar: jasmine.Spy;
  let abrir: jasmine.Spy;
  const cartera = {
    items: Array.from({ length: 8 }, (_, i) => ({ clienteId: `pac-${i}`, ordenes: 1, pendienteCop: 0, saldoCop: (8 - i) * 100_000 })),
    totalPendienteCop: 0,
    totalSaldoCop: 3_600_000,
  };

  async function montar(permisos: string[]): Promise<void> {
    validar = jasmine.createSpy('validar').and.returnValue(of(pago('g-1', 'validado_humano')));
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) });
    await TestBed.configureTestingModule({
      imports: [PagosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: PagosService,
          useValue: {
            listar: () => of({ items: [{ ...pago('g-1', 'pago_pendiente_validacion'), comprobantes: 1, ordenId: 'o-1', ordenNumero: 7, montoCop: 500_000 }], siguienteCursor: null }),
            resumen: () => of(RESUMEN),
            ordenesDeCliente: () => of([{ id: 'o-1', numero: 7, totalCop: 1_000_000, pagadoCop: 700_000, porValidarCop: 500_000, saldoCop: 300_000 }]),
            validar,
          },
        },
        { provide: ClientesService, useValue: { listar: () => of({ items: [], siguienteCursor: null }), obtener: () => of() } },
        { provide: OrdenesService, useValue: { cartera: () => of(cartera) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        {
          provide: SesionService,
          useValue: { puede: (p: string) => permisos.includes(p), soloLectura: () => false, usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(PagosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('por validar va primero; con Órdenes, «Por cobrar» y las barras: cinco clientes y «Otras 3»', async () => {
    await montar(['pago:leer', 'orden:leer']);
    const cifras = [...raiz().querySelectorAll('[data-cifra]')].map(c => c.getAttribute('data-cifra'));
    expect(cifras).toEqual(['por-validar', 'cobrado-hoy', 'cobrado-mes', 'por-cobrar']);
    expect(raiz().querySelector('[data-cifra=por-validar]')!.textContent).toContain('2 pagos');
    const barras = [...raiz().querySelectorAll('[data-barra]')].map(b => b.getAttribute('data-barra'));
    expect(barras).toEqual(['pac-0', 'pac-1', 'pac-2', 'pac-3', 'pac-4', 'otros']);
    expect(raiz().querySelector('[data-barra=otros]')!.textContent).toContain('Otras 3 clientes');
  });

  it('cada pestaña lleva su número, «Validados» y «Todos» incluidas; «Otras…» no lleva barra', async () => {
    await montar(['pago:leer', 'orden:leer']);
    const conteo = (filtro: string) => raiz().querySelector(`[data-filtro=${filtro}] .filtro__conteo`)?.textContent?.trim();
    expect(conteo('pago_pendiente_validacion')).toBe('2');
    expect(conteo('validado_humano')).toBe('6');
    expect(conteo('todos')).toBe('9');
    expect(raiz().querySelector('[data-barra=otros] .barras__lleno')).toBeNull();
    expect(raiz().querySelector('[data-barra=pac-0] .barras__lleno')).not.toBeNull();
  });

  it('rechazar pide el motivo con el botón en rojo', async () => {
    await montar(['pago:leer']);
    const fila = raiz().querySelector('[data-pago="g-1"]')!;
    const rechazar = [...fila.querySelectorAll('button')].find(b => b.textContent?.includes('PAGOS.RECHAZAR'))!;
    abrir.and.returnValue({ afterClosed: () => of(undefined) });
    rechazar.click();
    expect((abrir.calls.mostRecent().args[1].data as { destructivo?: boolean }).destructivo).toBeTrue();
  });

  it('sin Órdenes no hay «Por cobrar» ni barras', async () => {
    await montar(['pago:leer']);
    expect(raiz().querySelector('[data-cifra=por-cobrar]')).toBeNull();
    expect(raiz().querySelector('[data-grafica-por-cobrar]')).toBeNull();
  });

  it('validar un pago que supera el saldo de su orden avisa lo que queda a favor y lo valida aceptándolo', async () => {
    await montar(['pago:leer', 'orden:leer']);
    raiz().querySelector<HTMLButtonElement>('[data-validar="g-1"]')!.click();
    const datos = abrir.calls.mostRecent().args[1].data as { avisos: string[] };
    expect(datos.avisos[0]).toContain('quedan $');
    expect(datos.avisos[0]).toContain('a favor del cliente');
    expect(validar).toHaveBeenCalledWith('g-1', true);
  });
});
