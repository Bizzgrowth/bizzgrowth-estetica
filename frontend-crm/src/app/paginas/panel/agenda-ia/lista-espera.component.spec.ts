import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { EntradaListaEspera, VistaListaEspera } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ListaEsperaComponent } from './lista-espera.component';

const entrada = (id: string, estado: EntradaListaEspera['estado'], extra: Partial<EntradaListaEspera> = {}): EntradaListaEspera => ({
  id,
  conversacionId: '5001',
  servicio: 'Servicio básico',
  profesional: null,
  fecha: '2026-12-02',
  franja: 'tarde',
  estado,
  origen: 'ia',
  nota: null,
  cupoInicio: null,
  cupoMarcadoEn: null,
  avisadaEn: null,
  avisadaPor: null,
  avisadaPorIa: false,
  avisoIaFallo: null,
  venceEn: '2026-12-30T00:00:00.000Z',
  creadoEn: '2026-11-24T15:00:00.000Z',
  ...extra,
});
const vista = (activa: boolean, entradas: EntradaListaEspera[]): VistaListaEspera => ({ ajustes: { activa, iaAvisa: false, vigenciaDias: 30 }, entradas });

describe('ListaEsperaComponent', () => {
  let http: HttpTestingController;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: boolean;

  async function montar(permisos: string[], soloLectura: boolean, v: VistaListaEspera) {
    respuestaDialogo = false;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    await TestBed.configureTestingModule({
      imports: [ListaEsperaComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: SesionService, useValue: { puede: (p: string) => permisos.includes(p), soloLectura: () => soloLectura } },
      ],
    })
      .overrideComponent(ListaEsperaComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ListaEsperaComponent);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('agenda-ia/lista-espera') && r.method === 'GET').flush(v);
    fixture.detectChanges();
    return fixture;
  }

  it('apagada: lo dice con palabras llanas; las reglas solo con administrar', async () => {
    const f = await montar(['agenda-ia:ver'], false, vista(false, []));
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-estado-lista]')!.textContent).toContain('Apagada');
    expect(el.querySelector('[data-reglas-lista]')).toBeNull();
    expect(el.textContent).toContain('Nadie en la lista');
  });

  it('con administrar, el interruptor guarda por PATCH', async () => {
    const f = await montar(['agenda-ia:ver', 'agenda-ia:administrar'], false, vista(false, []));
    (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-lista-activa]')!.click();
    const r = http.expectOne(x => x.url.endsWith('agenda-ia/lista-espera/ajustes') && x.method === 'PATCH');
    expect(r.request.body).toEqual({ activa: true });
    expect(dialogo.open).not.toHaveBeenCalled();
    r.flush(vista(true, []));
  });

  it('apagar la lista pregunta antes (sin rojo); cancelado, no manda nada y la casilla sigue marcada', async () => {
    const f = await montar(['agenda-ia:ver', 'agenda-ia:administrar'], false, vista(true, []));
    const casilla = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-lista-activa]')!;
    casilla.click();
    http.expectNone(x => x.method === 'PATCH');
    expect(casilla.checked).toBeTrue();
    const datos = (dialogo.open.calls.mostRecent().args[1] as { data: { titulo: string; destructivo?: boolean } }).data;
    expect(datos.titulo).toBe('Apagar la lista de espera');
    expect(datos.destructivo).toBeFalsy();
    respuestaDialogo = true;
    casilla.click();
    const r = http.expectOne(x => x.url.endsWith('agenda-ia/lista-espera/ajustes') && x.method === 'PATCH');
    expect(r.request.body).toEqual({ activa: false });
    r.flush(vista(false, []));
  });

  it('«Descartar» pregunta en rojo; cancelado no la saca de la lista', async () => {
    const f = await montar(['agenda-ia:ver'], false, vista(true, [entrada('e-1', 'esperando')]));
    const el = f.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-accion="descartada"]')!.click();
    http.expectNone(x => x.method === 'POST');
    expect((dialogo.open.calls.mostRecent().args[1] as { data: { destructivo?: boolean } }).data.destructivo).toBeTrue();
    respuestaDialogo = true;
    el.querySelector<HTMLButtonElement>('[data-accion="descartada"]')!.click();
    const r = http.expectOne(x => x.url.endsWith('agenda-ia/lista-espera/e-1/accion') && x.method === 'POST');
    expect(r.request.body).toEqual({ accion: 'descartada' });
    r.flush(vista(true, []));
  });

  it('un cupo liberado se ve marcado y quien confirma citas marca «Ya le avisé»', async () => {
    const f = await montar(['agenda-ia:ver'], false, vista(true, [entrada('e-1', 'cupo_liberado', { cupoInicio: '2026-12-02T15:00:00-05:00', avisoIaFallo: 'fuera_de_ventana' })]));
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-cupo]')).not.toBeNull();
    expect(el.querySelector('[data-fallo-ia]')!.textContent).toContain('avísale tú');
    el.querySelector<HTMLButtonElement>('[data-accion="avisada"]')!.click();
    const r = http.expectOne(x => x.url.endsWith('agenda-ia/lista-espera/e-1/accion') && x.method === 'POST');
    expect(r.request.body).toEqual({ accion: 'avisada' });
    r.flush(vista(true, [entrada('e-1', 'avisada', { avisadaPor: 'Laura' })]));
    f.detectChanges();
    expect(el.textContent).toContain('Le avisó Laura');
  });

  it('solo lectura (Auditoría): ve la lista sin botones', async () => {
    const f = await montar(['agenda-ia:ver'], true, vista(true, [entrada('e-1', 'esperando')]));
    expect((f.nativeElement as HTMLElement).querySelector('[data-accion]')).toBeNull();
  });
});
