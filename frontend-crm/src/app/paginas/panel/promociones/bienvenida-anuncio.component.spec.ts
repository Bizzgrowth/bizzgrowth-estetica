import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { BienvenidaAnuncio } from '@bizzgrowth-crm/contratos';
import type { DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { BienvenidaAnuncioComponent } from './bienvenida-anuncio.component';

const una: BienvenidaAnuncio = {
  id: 'b-1',
  tipo: 'anuncio',
  referencia: '120210000001',
  nombre: 'Promo de noviembre',
  enfoque: 'Cuéntale primero cómo funciona la asesoría de este mes.',
  promocionId: null,
  promocionDescripcion: null,
  habilitada: true,
  actualizadoEn: '2026-11-24T15:00:00.000Z',
};

describe('BienvenidaAnuncioComponent', () => {
  let http: HttpTestingController;

  async function montar(permisos: string[]) {
    await TestBed.configureTestingModule({
      imports: [BienvenidaAnuncioComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: SesionService, useValue: { puede: (p: string) => permisos.includes(p), soloLectura: () => false } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(BienvenidaAnuncioComponent);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('promociones/bienvenidas') && r.method === 'GET').flush([una]);
    fixture.detectChanges();
    return fixture;
  }

  it('quien solo ve promociones ve las bienvenidas sin formulario ni botones', async () => {
    const f = await montar(['promociones:ver']);
    const el = f.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Promo de noviembre');
    expect(el.querySelector('[data-guardar-bienvenida]')).toBeNull();
    expect(el.querySelector('[data-editar-bienvenida]')).toBeNull();
  });

  it('quien administra: un formulario incompleto no sale; completo, se crea por POST', async () => {
    const f = await montar(['promociones:ver', 'promociones:administrar']);
    const el = f.nativeElement as HTMLElement;
    // QA (#22): con bienvenidas ya creadas, el formulario está plegado hasta «Nueva bienvenida».
    expect(el.querySelector('[data-guardar-bienvenida]')).toBeNull();
    el.querySelector<HTMLButtonElement>('[data-nueva-bienvenida]')!.click();
    f.detectChanges();
    // El interruptor del panel en la cabecera del formulario, no una casilla nativa.
    expect(el.querySelector('[data-bienvenida-habilitada]')!.getAttribute('role')).toBe('switch');
    // El número del anuncio dice de dónde se saca.
    expect(el.querySelector('[data-pista-anuncio]')?.textContent).toContain('Administrador de anuncios de Meta');
    el.querySelector<HTMLButtonElement>('[data-guardar-bienvenida]')!.click();
    http.expectNone(r => r.method === 'POST');
    f.componentInstance.borrador.set({ id: null, tipo: 'campana', referencia: 'labios', nombre: 'Labios', enfoque: 'Habla de la asesoría de labios.', promocionId: '', habilitada: false });
    f.componentInstance.guardar();
    const r = http.expectOne(x => x.url.endsWith('promociones/bienvenidas') && x.method === 'POST');
    expect(r.request.body).toEqual({ tipo: 'campana', referencia: 'labios', nombre: 'Labios', enfoque: 'Habla de la asesoría de labios.', promocionId: null, habilitada: false });
    r.flush([una]);
  });

  it('borrar pide la confirmación compartida en rojo con su nombre; con el no, no borra; con el sí, DELETE', async () => {
    const f = await montar(['promociones:ver', 'promociones:administrar']);
    const el = f.nativeElement as HTMLElement;
    const abrir = spyOn(f.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(false) } as never);
    el.querySelector<HTMLButtonElement>('[data-borrar-bienvenida]')!.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: DatosConfirmar }).data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.detalle).toContain('Promo de noviembre');
    http.expectNone(r => r.method === 'DELETE');
    abrir.and.returnValue({ afterClosed: () => of(true) } as never);
    el.querySelector<HTMLButtonElement>('[data-borrar-bienvenida]')!.click();
    http.expectOne(r => r.url.endsWith('promociones/bienvenidas/b-1') && r.method === 'DELETE').flush([]);
    f.detectChanges();
    expect(el.textContent).not.toContain('Promo de noviembre');
  });
});
