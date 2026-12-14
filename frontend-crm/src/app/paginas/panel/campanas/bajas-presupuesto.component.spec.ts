import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { BajasPresupuestoComponent } from './bajas-presupuesto.component';
import { EnvioCampanasService, type BajaCampanas, type PresupuestoCampanas, type VistaBajasCampanas } from './envio-campanas.service';

/**
 * el límite de mensajes del mes y las bajas por WhatsApp.: sin
 * dinero ni cifras de gasto; sin límite no se dice nada; cerca o al llegar, un
 * aviso en palabras. Con una baja, se puede levantar con motivo.
 */

function presupuesto(parcial: Partial<PresupuestoCampanas> = {}): PresupuestoCampanas {
  return {
    activo: false,
    motivo: 'Aún no hay un límite mensual de mensajes de campaña: no hay aviso ni pausa por límite.',
    mes: '2026-10',
    alerta: null,
    agotado: false,
    alertasRegistradas: [],
    ...parcial,
  };
}

const BAJA: BajaCampanas = {
  id: 'b-1',
  regla: 'mensaje:baja',
  escritoEn: '2026-10-25T15:00:00.000Z',
  registradaEn: '2026-10-25T15:00:10.000Z',
  conversacion: '321',
  levantada: null,
  personas: [{ tipo: 'cliente', id: 'p-1', nombre: 'Ana' }],
};

function bajas(parcial: Partial<VistaBajasCampanas> = {}): VistaBajasCampanas {
  return {
    activas: 1,
    items: [BAJA],
    lecturaActiva: true,
    lista: { mensajes: ['baja', 'stop'], reglas: [{ id: 'no-me-escriban', descripcion: '«no me escriban»' }], frases: [], excepciones: [] },
    avisos: [],
    ...parcial,
  };
}

describe('BajasPresupuestoComponent', () => {
  let levantarBaja: jasmine.Spy;
  let abrir: jasmine.Spy;

  async function montar(opciones: { p?: PresupuestoCampanas; b?: VistaBajasCampanas | 'falla'; puede?: boolean; motivo?: string } = {}) {
    levantarBaja = jasmine.createSpy('levantarBaja').and.returnValue(of({ ...BAJA, levantada: { en: '2026-10-25T16:00:00.000Z', por: 'Aprobadora', motivo: 'x' } }));
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(opciones.motivo) });
    const servicio = {
      presupuesto: () => of(opciones.p ?? presupuesto()),
      bajas: () => (opciones.b === 'falla' ? throwError(() => new Error('sin red')) : of(opciones.b ?? bajas())),
      levantarBaja,
    };
    TestBed.configureTestingModule({
      imports: [BajasPresupuestoComponent],
      providers: [
        provideNoopAnimations(),
        { provide: EnvioCampanasService, useValue: servicio },
        { provide: SesionService, useValue: { puede: () => opciones.puede ?? true } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
      ],
    });
    // MatDialogModule trae su propio MatDialog: se sustituye en todas partes.
    TestBed.overrideProvider(MatDialog, { useValue: { open: abrir } });
    await TestBed.compileComponents();
    const fixture = TestBed.createComponent(BajasPresupuestoComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('sin límite configurado no dice nada', async () => {
    const fixture = await montar();
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="presupuesto"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="presupuesto-alerta"]')).toBeNull();
  });

  it('cerca del límite avisa en palabras; al llegar, que los envíos siguen el mes próximo; nunca dinero ni cifras', async () => {
    let fixture = await montar({ p: presupuesto({ activo: true, motivo: null, alerta: 80 }) });
    let raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="presupuesto-alerta"]')?.textContent).toContain('Queda poco del límite de mensajes de campaña de este mes.');
    expect(raiz.querySelector('[data-prueba="presupuesto"]')?.textContent ?? '').not.toMatch(/presupuesto|costo|tarifa|USD|COP|%|[0-9]/i);
    TestBed.resetTestingModule();
    fixture = await montar({ p: presupuesto({ activo: true, motivo: 'agotado', alerta: 100, agotado: true }) });
    raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="presupuesto-alerta"]')?.textContent).toContain(
      'Se alcanzó el límite de mensajes de campaña de este mes; los envíos siguen el mes próximo.',
    );
    expect(raiz.querySelector('[data-prueba="presupuesto"]')?.textContent ?? '').not.toMatch(/presupuesto|costo|tarifa|USD|COP|%|[0-9]/i);
  });

  it('muestra las bajas activas con el primer nombre y lo que escribió (sin el código de la regla), y deja levantar una con motivo', async () => {
    const fixture = await montar({ motivo: 'El cliente pidió volver a recibir promociones' });
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="bajas-activas"]')?.textContent?.trim()).toBe('1');
    raiz.querySelector<HTMLButtonElement>('[data-prueba="ver-bajas"]')!.click();
    fixture.detectChanges();
    const lista = raiz.querySelector('[data-prueba="lista-bajas"]')?.textContent ?? '';
    expect(lista).toContain('Ana (cliente)');
    expect(lista).toContain('escribió que no quiere recibir mensajes');
    expect(lista).not.toContain('mensaje:baja');
    raiz.querySelector<HTMLButtonElement>('[data-prueba="levantar-baja"]')!.click();
    expect(abrir).toHaveBeenCalled();
    expect(levantarBaja).toHaveBeenCalledWith('b-1', 'El cliente pidió volver a recibir promociones');
  });

  it('sin motivo no se levanta nada; sin permiso no se ofrece «Levantar»', async () => {
    let fixture = await montar({ motivo: undefined });
    let raiz = fixture.nativeElement as HTMLElement;
    raiz.querySelector<HTMLButtonElement>('[data-prueba="ver-bajas"]')!.click();
    fixture.detectChanges();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="levantar-baja"]')!.click();
    expect(levantarBaja).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    fixture = await montar({ puede: false });
    raiz = fixture.nativeElement as HTMLElement;
    raiz.querySelector<HTMLButtonElement>('[data-prueba="ver-bajas"]')!.click();
    fixture.detectChanges();
    expect(raiz.querySelector('[data-prueba="levantar-baja"]')).toBeNull();
  });

  it('avisa si el CRM no lee Chatwoot (no ve bajas nuevas), y si no se pudieron leer', async () => {
    let fixture = await montar({ b: bajas({ lecturaActiva: false }) });
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="bajas-sin-lectura"]')).not.toBeNull();
    // mientras la lectura arranca, en neutro y sin la alarma.
    TestBed.resetTestingModule();
    fixture = await montar({ b: bajas({ lecturaActiva: false, conectando: true }) });
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="bajas-conectando"]')?.textContent).toContain('Conectando con Chatwoot');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="bajas-sin-lectura"]')).toBeNull();
    TestBed.resetTestingModule();
    fixture = await montar({ b: 'falla' });
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="bajas-fallo"]')).not.toBeNull();
  });

  it('dice qué cuenta como baja', async () => {
    const fixture = await montar();
    const raiz = fixture.nativeElement as HTMLElement;
    raiz.querySelector<HTMLButtonElement>('[data-prueba="ver-lista-baja"]')!.click();
    fixture.detectChanges();
    const texto = raiz.querySelector('[data-prueba="lista-baja"]')?.textContent ?? '';
    expect(texto).toContain('baja · stop');
    expect(texto).toContain('«no me escriban»');
    expect(texto).toContain('bájale el precio');
  });
});
