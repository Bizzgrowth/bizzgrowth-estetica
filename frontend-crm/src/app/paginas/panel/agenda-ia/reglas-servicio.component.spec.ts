import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import type { ReglaServicioAgendaIa } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AYUDA_REGLAS_SERVICIO, ReglasServicioAgendaIaComponent } from './reglas-servicio.component';

/**
 * «Reglas de la agenda de la IA › Por servicio». La lista con «Como los demás» o la regla en una frase,
 * quiénes lo hacen (de «Servicios», solo lectura); el formulario con días, horas, duración y profesionales,
 * cada uno con su ayuda (?); guardar y quitar. Sin permiso para administrar, sin botones (la API responde 403). Datos
 * [EJEMPLO]; nada sale a la red.
 */

const API = '/api/agenda-ia/servicios';

function regla(id: string, extra: Partial<ReglaServicioAgendaIa> = {}): ReglaServicioAgendaIa {
  return {
    servicioId: id,
    servicio: `Servicio ${id} [EJEMPLO]`,
    categoria: 'Aplicaciones',
    tieneRegla: false,
    dias: null,
    desde: null,
    hasta: null,
    duracionMin: null,
    segunProfesionales: false,
    profesionales: [],
    actualizadoPor: null,
    actualizadoEn: null,
    ...extra,
  };
}

describe('ReglasServicioAgendaIaComponent', () => {
  let fixture: ComponentFixture<ReglasServicioAgendaIaComponent>;
  let http: HttpTestingController;
  let exito: jasmine.Spy;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: boolean;

  async function montar(m: { administrar?: boolean; lista?: ReglaServicioAgendaIa[] } = {}): Promise<void> {
    exito = jasmine.createSpy('exito');
    respuestaDialogo = false;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    await TestBed.configureTestingModule({
      imports: [ReglasServicioAgendaIaComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: NotificadorService, useValue: { exito, error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
      ],
    })
      .overrideComponent(ReglasServicioAgendaIaComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ReglasServicioAgendaIaComponent);
    fixture.componentRef.setInput('puedeAdministrar', m.administrar !== false);
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith(API) && r.method === 'GET').flush(
      m.lista ?? [
        regla('a', { tieneRegla: true, dias: [2, 4], desde: '08:00', hasta: '12:00', duracionMin: 90, profesionales: ['Profesional [EJEMPLO]'], actualizadoPor: 'Admin [EJEMPLO]', actualizadoEn: '2026-11-23T15:00:00.000Z' }),
        regla('b'),
      ],
    );
    await refrescar();
  }

  afterEach(() => http.verify());

  async function refrescar(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const uno = <T extends HTMLElement = HTMLElement>(selector: string) => raiz().querySelector<T>(selector);
  const fila = (id: string) => uno(`[data-regla-servicio="${id}"]`)!;
  const pedido = (id: string, metodo: string): TestRequest => http.expectOne(r => r.url.endsWith(`${API}/${id}/regla`) && r.method === metodo);

  it('la lista dice la regla en una frase, «Como los demás» sin ella, quiénes lo hacen', async () => {
    await montar();
    expect(fila('a').textContent).toContain('Se ofrece los martes y jueves, de 8:00 a. m. a 12:00 p. m.; la cita dura 90 minutos.');
    expect(fila('a').textContent).toContain('Profesional [EJEMPLO]');
    expect(fila('b').textContent).toContain('Como los demás');
    expect(fila('b').textContent).toContain('Nadie marcado');
    expect(raiz().querySelectorAll('[data-editar-regla]').length).toBe(2);
  });

  it('primero los que tienen regla, y la regla se edita dentro de la tarjeta de su servicio (no al final de la lista)', async () => {
    await montar({ lista: [regla('x'), regla('y', { tieneRegla: true, dias: [1] }), regla('z')] });
    const orden = Array.from(raiz().querySelectorAll('[data-regla-servicio]')).map(li => li.getAttribute('data-regla-servicio'));
    expect(orden).toEqual(['y', 'x', 'z']);
    (fila('z').querySelector('[data-editar-regla]') as HTMLButtonElement).click();
    await refrescar();
    expect(fila('z').querySelector('[data-formulario-regla]')).not.toBeNull();
    expect(fila('z').classList).toContain('reglas-lista__item--abierta');
    expect(raiz().querySelectorAll('[data-formulario-regla]').length).toBe(1);
  });

  it('poner una regla: cada campo con su ayuda (?), vista previa con la frase de la IA y PUT con lo elegido', async () => {
    await montar();
    (fila('b').querySelector('[data-editar-regla]') as HTMLButtonElement).click();
    await refrescar();
    // Ayuda en días, horas, duración y profesionales.
    expect(raiz().querySelectorAll('[data-formulario-regla] [data-ayuda]').length).toBe(4);
    for (const d of ['1', '3']) (uno(`[data-dia="${d}"]`) as HTMLInputElement).click();
    const desde = uno<HTMLInputElement>('[data-regla-desde]')!;
    desde.value = '09:00';
    desde.dispatchEvent(new Event('change'));
    const duracion = uno<HTMLInputElement>('[data-regla-duracion]')!;
    duracion.value = '45';
    duracion.dispatchEvent(new Event('input'));
    (uno('[data-regla-profesionales]') as HTMLInputElement).click();
    await refrescar();
    expect(uno('[data-vista-previa]')?.textContent).toContain('Se ofrece los lunes y miércoles, desde las 9:00 a. m.; la cita dura 45 minutos; solo cuando atiende alguno de sus profesionales.');
    // Nadie marcado en Servicios: se avisa que no limita.
    expect(uno('[data-sin-profesionales]')).not.toBeNull();
    (uno('[data-guardar-regla]') as HTMLButtonElement).click();
    const put = pedido('b', 'PUT');
    expect(put.request.body).toEqual({ dias: [1, 3], desde: '09:00', hasta: null, duracionMin: 45, segunProfesionales: true });
    put.flush(regla('b', { tieneRegla: true, dias: [1, 3], desde: '09:00', duracionMin: 45, segunProfesionales: true }));
    await refrescar();
    expect(exito).toHaveBeenCalledWith('Regla guardada: la IA ya la aplica.');
    expect(uno('[data-formulario-regla]')).toBeNull();
    expect(fila('b').getAttribute('data-tiene-regla')).toBe('true');
  });

  it('una regla mal escrita no se manda: dice qué corregir', async () => {
    await montar();
    (fila('b').querySelector('[data-editar-regla]') as HTMLButtonElement).click();
    await refrescar();
    for (const [sel, valor] of [['[data-regla-desde]', '12:00'], ['[data-regla-hasta]', '10:00']]) {
      const campo = uno<HTMLInputElement>(sel)!;
      campo.value = valor;
      campo.dispatchEvent(new Event('change'));
    }
    (uno('[data-guardar-regla]') as HTMLButtonElement).click();
    await refrescar();
    expect(uno('[data-error-regla]')?.textContent).toContain('«Hasta» debe ser después de «Desde».');
  });

  it('quitar la regla: pregunta en rojo; confirmado, DELETE y vuelve a «Como los demás»', async () => {
    await montar();
    (fila('a').querySelector('[data-editar-regla]') as HTMLButtonElement).click();
    await refrescar();
    (uno('[data-quitar-regla]') as HTMLButtonElement).click();
    http.expectNone(r => r.method === 'DELETE');
    const datos = (dialogo.open.calls.mostRecent().args[1] as { data: { titulo: string; destructivo?: boolean; mensaje: string } }).data;
    expect(datos.titulo).toBe('Quitar la regla');
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('las citas que ya hay no cambian');
    respuestaDialogo = true;
    (uno('[data-quitar-regla]') as HTMLButtonElement).click();
    pedido('a', 'DELETE').flush(regla('a', { profesionales: ['Profesional [EJEMPLO]'] }));
    await refrescar();
    expect(exito).toHaveBeenCalledWith('Regla quitada: se ofrece como los demás.');
    expect(fila('a').textContent).toContain('Como los demás');
  });

  it('sin permiso para administrar: la lista se ve sin botones', async () => {
    await montar({ administrar: false });
    expect(uno('[data-editar-regla]')).toBeNull();
    expect(AYUDA_REGLAS_SERVICIO.profesionales).toContain('«Servicios»');
  });
});
