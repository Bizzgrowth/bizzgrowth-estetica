import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { OrdenesService, type OrdenVista } from '../../../core/shared/services/ordenes.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { OrdenesComponent } from './ordenes.component';

/**
 * Órdenes: arriba «Por cobrar» y «Por hacer» por separado (sin la cascada de nombres); cada orden abierta muestra las
 * dos cuentas lado a lado (el caso de la configuración: $5.000.000 con $1.000.000 hecho deja $4.000.000 por hacer; un abono
 * validado de $2.000.000 deja $3.000.000 por cobrar) y «Registrar abono» abre el cobro con esa orden. Datos [EJEMPLO].
 */
const ORDEN: OrdenVista = {
  id: 'o-1', numero: 12, clienteId: 'pac-1', profesionalId: null, estado: 'emitida', emitidaEn: '2026-11-20T15:00:00.000Z', notas: null,
  items: [
    { id: 'i-1', servicioId: 'p', descripcion: 'Sesión [EJEMPLO]', cantidad: 1, precioUnitarioCop: 1_000_000, subtotalCop: 1_000_000, ejecutado: true, ejecutadoEn: '2026-11-21T15:00:00.000Z' },
    { id: 'i-2', servicioId: 'p', descripcion: 'Servicio [EJEMPLO]', cantidad: 1, precioUnitarioCop: 4_000_000, subtotalCop: 4_000_000, ejecutado: false, ejecutadoEn: null },
  ],
  totalCop: 5_000_000, ejecutadoCop: 1_000_000, pendienteCop: 4_000_000, pagadoCop: 2_000_000, porValidarCop: 0, saldoCop: 3_000_000, aFavorCop: 0,
  creadoEn: '2026-11-20T14:00:00.000Z',
};

describe('OrdenesComponent', () => {
  let fixture: ComponentFixture<OrdenesComponent>;
  let abrir: jasmine.Spy;

  beforeEach(async () => {
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(undefined) });
    await TestBed.configureTestingModule({
      imports: [OrdenesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        {
          provide: OrdenesService,
          useValue: {
            listar: (estado?: string) => of({ items: estado === 'borrador' ? [] : [ORDEN], siguienteCursor: null }),
            cartera: () => of({ items: [{ clienteId: 'pac-1', ordenes: 1, pendienteCop: 4_000_000, saldoCop: 3_000_000 }], totalPendienteCop: 4_000_000, totalSaldoCop: 3_000_000 }),
          },
        },
        { provide: ClientesService, useValue: { listar: () => of({ items: [{ id: 'pac-1', nombres: 'Ana', primerApellido: 'Ejemplo' }], siguienteCursor: null }) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        {
          provide: SesionService,
          useValue: { puede: (p: string) => ['orden:leer', 'pago:leer'].includes(p), soloLectura: () => false, usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(OrdenesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('arriba, por cobrar y por hacer por separado, y ya no la lista de nombres y montos', () => {
    expect(raiz().querySelector('[data-cifra=por-cobrar]')!.textContent).toContain('3.000.000');
    expect(raiz().querySelector('[data-cifra=por-hacer]')!.textContent).toContain('4.000.000');
    expect(raiz().querySelector('.cartera__lista')).toBeNull();
  });

  it('la orden abierta muestra las dos cuentas sin mezclarlas y «Registrar abono» abre el cobro con esa orden', () => {
    raiz().querySelector<HTMLButtonElement>('.orden__cabecera')!.click();
    fixture.detectChanges();
    const hacer = raiz().querySelector('[data-cuenta=hacer]')!.textContent!;
    const pagar = raiz().querySelector('[data-cuenta=pagar]')!.textContent!;
    expect(hacer).toContain('Por hacer');
    expect(hacer).toContain('4.000.000');
    expect(pagar).toContain('Pagos validados');
    expect(pagar).toContain('3.000.000');
    raiz().querySelector<HTMLButtonElement>('[data-abonar]')!.click();
    expect(abrir.calls.mostRecent().args[1].data).toEqual({ clienteId: 'pac-1', nombre: 'Ana Ejemplo', ordenId: 'o-1' });
  });
});

/**
 * Una orden en borrador se borra con confirmación en rojo que dice qué se pierde; no dice «Emitida el» mientras sea
 * borrador. Una emitida no ofrece borrar. Datos [EJEMPLO].
 */
describe('OrdenesComponent · borrar borrador', () => {
  let fixture: ComponentFixture<OrdenesComponent>;
  let abrir: jasmine.Spy;
  let borrar: jasmine.Spy;
  const BORRADOR: OrdenVista = { ...ORDEN, id: 'o-2', numero: 25, estado: 'borrador', emitidaEn: null, totalCop: 0, saldoCop: 0 };

  beforeEach(async () => {
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) });
    borrar = jasmine.createSpy('borrar').and.returnValue(of({ borrada: true }));
    await TestBed.configureTestingModule({
      imports: [OrdenesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        {
          provide: OrdenesService,
          useValue: {
            listar: () => of({ items: [BORRADOR, ORDEN], siguienteCursor: null }),
            cartera: () => of({ items: [], totalPendienteCop: 0, totalSaldoCop: 0 }),
            borrar,
          },
        },
        { provide: ClientesService, useValue: { listar: () => of({ items: [{ id: 'pac-1', nombres: 'Ana', primerApellido: 'Ejemplo' }], siguienteCursor: null }) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        {
          provide: SesionService,
          useValue: { puede: (p: string) => ['orden:leer'].includes(p), soloLectura: () => false, usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(OrdenesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  const abrirOrden = (id: string) => {
    raiz().querySelector<HTMLButtonElement>(`[data-orden="${id}"] .orden__cabecera`)!.click();
    fixture.detectChanges();
  };

  it('el borrador dice cuándo se creó, no «Emitida el», y se borra tras confirmar en rojo', () => {
    abrirOrden('o-2');
    const fecha = raiz().querySelector('[data-orden="o-2"] [data-fecha-orden]')!.textContent!;
    expect(fecha).toContain('Creada el');
    expect(fecha).not.toContain('ORDENES.EMITIDA_EL');
    raiz().querySelector<HTMLButtonElement>('[data-orden="o-2"] [data-borrar-borrador]')!.click();
    const datos = abrir.calls.mostRecent().args[1].data as { destructivo: boolean; mensaje: string; detalle: string };
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('No se puede deshacer');
    expect(datos.detalle).toContain('Ana Ejemplo');
    expect(borrar).toHaveBeenCalledOnceWith('o-2');
  });

  it('una orden emitida no ofrece borrar', () => {
    abrirOrden('o-1');
    expect(raiz().querySelector('[data-orden="o-1"] [data-borrar-borrador]')).toBeNull();
  });
});
