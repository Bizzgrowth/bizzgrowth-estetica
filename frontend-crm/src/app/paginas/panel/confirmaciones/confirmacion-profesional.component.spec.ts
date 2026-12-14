import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router, provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type {
  AvisoAgendaVista,
  CodigoPermiso,
  ListaSolicitudesProfesional,
  ResultadoRespuestaProfesional,
  SolicitudProfesionalVista,
} from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { ConfirmacionProfesionalComponent } from './confirmacion-profesional.component';

/**
 * «Confirmación del profesional» en la bandeja
 * de Confirmaciones: insignia del estado, «aviso sin canal: falta …», filtro
 * «esperando profesional», las tres acciones con permiso, la sugerencia tras
 * un rechazo y los avisos de agenda. Las peticiones pasan por el
 * servicio real y `HttpTestingController`: ninguna sale a la red. Los nombres
 * son [EJEMPLO]. Las lecturas van por la caché común: tras registrar se
 * vuelven a pedir porque la acción invalida `confirmaciones` y `agenda`.
 */

function solicitud(id: string, extra: Partial<SolicitudProfesionalVista> = {}): SolicitudProfesionalVista {
  return {
    id,
    citaId: `cita-${id}`,
    profesionalId: 'e-1',
    profesionalNombre: 'Profesional [EJEMPLO]',
    clienteNombre: 'Cliente [EJEMPLO]',
    citaTipo: 'asesoria',
    citaEstado: 'propuesta',
    citaInicio: '2026-11-04T14:00:00.000Z',
    citaFin: '2026-11-04T14:30:00.000Z',
    estado: 'pendiente',
    intentos: 0,
    maxIntentos: 3,
    ultimoIntentoEn: null,
    faltasCanal: ['interruptor', 'plantilla'],
    propuesta: null,
    sugerencia: null,
    respondidaEn: null,
    respondidaPorNombre: null,
    canalRespuesta: null,
    nota: null,
    escaladaEn: null,
    creadoEn: '2026-11-03T15:00:00.000Z',
    ...extra,
  };
}

function lista(items: SolicitudProfesionalVista[], interruptor = false): ListaSolicitudesProfesional {
  return { items, canal: { interruptor, plantilla: false, espacioMinutos: 120, maxIntentos: 3 } };
}

function resultado(extra: Partial<ResultadoRespuestaProfesional> = {}): ResultadoRespuestaProfesional {
  return { solicitudId: 's-1', citaId: 'cita-s-1', estado: 'confirmada', citaEstado: 'confirmada_local', aplicada: true, propuesta: null, sugerencia: null, ...extra };
}

const AVISO: AvisoAgendaVista = {
  id: 'a-1',
  citaId: 'cita-s-1',
  clienteId: 'p-1',
  evento: 'cita_creada',
  para: 'recepcion',
  citaInicio: '2026-11-04T14:00:00.000Z',
  profesionalNombre: 'Profesional [EJEMPLO]',
  detalle: null,
  creadoEn: '2026-11-03T15:00:00.000Z',
  vistoEn: null,
};

describe('ConfirmacionProfesionalComponent', () => {
  let fixture: ComponentFixture<ConfirmacionProfesionalComponent>;
  let component: ConfirmacionProfesionalComponent;
  let http: HttpTestingController;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: unknown;
  let exito: jasmine.Spy;
  let error: jasmine.Spy;
  let aviso: jasmine.Spy;

  async function montar(
    permisos: CodigoPermiso[],
    items: SolicitudProfesionalVista[] = [solicitud('s-1')],
    avisos: AvisoAgendaVista[] = [AVISO],
  ): Promise<void> {
    respuestaDialogo = undefined;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    exito = jasmine.createSpy('exito');
    error = jasmine.createSpy('error');
    aviso = jasmine.createSpy('aviso');
    await TestBed.configureTestingModule({
      imports: [ConfirmacionProfesionalComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito, error, aviso } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            usuario: signal({ id: 'u-prueba' }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideComponent(ConfirmacionProfesionalComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ConfirmacionProfesionalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    const peticion = http.expectOne(r => r.url.endsWith('/confirmaciones/profesional') && r.method === 'GET');
    expect(peticion.request.params.get('filtro')).toBe('esperando');
    peticion.flush(lista(items));
    http.expectOne(r => r.url.endsWith('/agenda/avisos') && r.method === 'GET').flush({ items: avisos });
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function fila(id: string): HTMLElement {
    const elemento = raiz().querySelector<HTMLElement>(`tr[data-solicitud="${id}"]`);
    if (!elemento) throw new Error(`no está la fila ${id}`);
    return elemento;
  }

  /** Tras una acción, la caché invalidada vuelve a pedir la lista y los avisos. */
  function recargar(items: SolicitudProfesionalVista[] = [], avisos: AvisoAgendaVista[] = []): void {
    http.expectOne(r => r.url.endsWith('/confirmaciones/profesional') && r.method === 'GET').flush(lista(items));
    http.expectOne(r => r.url.endsWith('/agenda/avisos') && r.method === 'GET').flush({ items: avisos });
    fixture.detectChanges();
  }

  it('muestra la insignia del estado, los avisos enviados y «Sin aviso automático: falta …» mientras espera', async () => {
    await montar(['cita:leer']);
    const f = fila('s-1');
    expect(f.querySelector('[data-estado-profesional]')?.textContent).toContain('Esperando al profesional');
    expect(f.textContent).toContain('0 de 3 avisos');
    expect(f.querySelector('[data-sin-canal]')?.textContent?.trim()).toBe(
      'Sin aviso automático: falta encender el envío por WhatsApp y la plantilla aprobada por Meta',
    );
    expect(raiz().querySelector('[data-canal-apagado]')?.textContent).toContain('se enciende');
  });

  it('sin el permiso de la Agenda no hay acciones; con él aparecen las tres', async () => {
    await montar(['perfil:leer']);
    expect(fila('s-1').querySelector('[data-registrar-confirmacion]')).toBeNull();
    expect(fila('s-1').querySelector('[data-otra-hora]')).toBeNull();
    TestBed.resetTestingModule();
    await montar(['cita:leer']);
    expect(fila('s-1').querySelector('[data-registrar-confirmacion]')).not.toBeNull();
    expect(fila('s-1').querySelector('[data-registrar-rechazo]')).not.toBeNull();
    expect(fila('s-1').querySelector('[data-otra-hora]')).not.toBeNull();
  });

  it('una solicitud ya confirmada o cerrada no ofrece acciones aunque haya permiso', async () => {
    await montar(['cita:leer'], [
      solicitud('s-1', { estado: 'confirmada', faltasCanal: [], respondidaEn: '2026-11-03T16:00:00.000Z', canalRespuesta: 'whatsapp' }),
      solicitud('s-2', { estado: 'sin_respuesta', faltasCanal: [] }),
      solicitud('s-3', { estado: 'escalada', intentos: 3, faltasCanal: [] }),
    ]);
    expect(fila('s-1').querySelector('[data-registrar-confirmacion]')).toBeNull();
    expect(fila('s-1').textContent).toContain('Por WhatsApp');
    expect(fila('s-1').querySelector('[data-sin-canal]')).toBeNull();
    expect(fila('s-2').querySelector('[data-registrar-confirmacion]')).toBeNull();
    expect(fila('s-3').querySelector('[data-registrar-confirmacion]')).withContext('la escalada sigue aceptando la respuesta').not.toBeNull();
    expect(fila('s-3').textContent).toContain('Sin respuesta: la decide supervisión');
  });

  it('«Registrar confirmación» envía sin preguntar y recarga', async () => {
    await montar(['cita:leer']);
    fila('s-1').querySelector<HTMLButtonElement>('[data-registrar-confirmacion]')!.click();
    const peticion = http.expectOne(r => r.url.endsWith('/confirmaciones/profesional/s-1/confirmar'));
    expect(peticion.request.method).toBe('POST');
    expect(peticion.request.body).toEqual({});
    peticion.flush(resultado());
    recargar();
    expect(exito).toHaveBeenCalledWith('Confirmación del profesional registrada.');
    expect(dialogo.open).not.toHaveBeenCalled();
  });

  it('«Registrar rechazo» pregunta antes y solo envía si se acepta', async () => {
    await montar(['cita:leer']);
    respuestaDialogo = false;
    fila('s-1').querySelector<HTMLButtonElement>('[data-registrar-rechazo]')!.click();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect((dialogo.open.calls.mostRecent().args[1] as { data: { mensaje: string } }).data.mensaje).toContain('Al cliente no se le escribe');
    http.expectNone(r => r.url.includes('/rechazar'));

    respuestaDialogo = true;
    fila('s-1').querySelector<HTMLButtonElement>('[data-registrar-rechazo]')!.click();
    http
      .expectOne(r => r.url.endsWith('/confirmaciones/profesional/s-1/rechazar'))
      .flush(resultado({ estado: 'rechazada', citaEstado: 'liberada', sugerencia: { inicio: '2026-11-03T15:30:00.000Z', fin: '2026-11-03T16:00:00.000Z' } }));
    recargar([solicitud('s-1', { estado: 'rechazada', faltasCanal: [], sugerencia: { inicio: '2026-11-03T15:30:00.000Z', fin: '2026-11-03T16:00:00.000Z' } })]);
    expect(exito).toHaveBeenCalled();
  });

  it('tras un rechazo muestra la siguiente disponibilidad como sugerencia (o que no la hay)', async () => {
    await montar(['cita:leer'], [
      solicitud('s-1', { estado: 'rechazada', faltasCanal: [], sugerencia: { inicio: '2026-11-03T15:30:00.000Z', fin: '2026-11-03T16:00:00.000Z' } }),
      solicitud('s-2', { estado: 'rechazada', faltasCanal: [] }),
    ]);
    expect(fila('s-1').querySelector('[data-sugerencia]')?.textContent).toContain('Siguiente disponibilidad');
    expect(fila('s-2').querySelector('[data-sugerencia]')?.textContent).toContain('Sin disponibilidad');
  });

  it('«Otra hora» manda la hora del negocio con su zona; sin hora no envía', async () => {
    await montar(['cita:leer']);
    fila('s-1').querySelector<HTMLButtonElement>('[data-otra-hora]')!.click();
    fixture.detectChanges();
    expect(fila('s-1').querySelector('[data-form-otra-hora]')).not.toBeNull();
    fila('s-1').querySelector<HTMLButtonElement>('[data-guardar-otra-hora]')!.click();
    expect(aviso).toHaveBeenCalled();
    http.expectNone(r => r.url.includes('/proponer'));

    const entrada = fila('s-1').querySelector<HTMLInputElement>('[data-hora-propuesta]')!;
    entrada.value = '2026-11-04T10:00';
    entrada.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    fila('s-1').querySelector<HTMLButtonElement>('[data-guardar-otra-hora]')!.click();
    const peticion = http.expectOne(r => r.url.endsWith('/confirmaciones/profesional/s-1/proponer'));
    expect(peticion.request.body).toEqual({ inicio: '2026-11-04T10:00:00-05:00' });
    peticion.flush(
      resultado({ estado: 'propone_otra', citaEstado: 'propuesta', propuesta: { inicio: '2026-11-04T15:00:00.000Z', fin: '2026-11-04T15:30:00.000Z', valida: false, motivo: 'cruce' } }),
    );
    recargar();
    expect(aviso).toHaveBeenCalledWith('Registrado, pero la hora propuesta no cabe: se cruza con otra cita.');
  });

  it('una hora propuesta se ve con si cabe o no en la agenda', async () => {
    await montar(['cita:leer'], [
      solicitud('s-1', { estado: 'propone_otra', faltasCanal: [], propuesta: { inicio: '2026-11-04T15:00:00.000Z', fin: '2026-11-04T15:30:00.000Z', valida: true, motivo: null } }),
      solicitud('s-2', { estado: 'propone_otra', faltasCanal: [], propuesta: { inicio: '2026-11-04T18:00:00.000Z', fin: '2026-11-04T18:30:00.000Z', valida: false, motivo: 'fuera_de_franja' } }),
    ]);
    expect(fila('s-1').querySelector('[data-propuesta]')?.textContent).toContain('cabe en su agenda');
    expect(fila('s-2').querySelector('[data-propuesta]')?.textContent).toContain('no cabe: fuera de la jornada del profesional');
  });

  it('el filtro vuelve a pedir la lista con el filtro elegido', async () => {
    await montar(['cita:leer']);
    elegirOpcion(raiz(), '[data-filtro-profesional]', 'respondidas');
    // El filtro va en la clave de la caché: se pide en la siguiente vuelta.
    fixture.detectChanges();
    const peticion = http.expectOne(r => r.url.endsWith('/confirmaciones/profesional'));
    expect(peticion.request.params.get('filtro')).toBe('respondidas');
    peticion.flush(lista([], true));
    fixture.detectChanges();
    expect(raiz().textContent).toContain('No hay confirmaciones del profesional');
    const nota = raiz().querySelector('[data-canal-apagado]')?.textContent ?? '';
    expect(nota).toContain('la plantilla del aviso tiene que quedar aprobada');
    expect(nota).withContext('con el interruptor encendido no dice dónde se enciende').not.toContain('se enciende');
  });

  it('un error al registrar se notifica y deja de bloquear la fila', async () => {
    await montar(['cita:leer']);
    fila('s-1').querySelector<HTMLButtonElement>('[data-registrar-confirmacion]')!.click();
    http
      .expectOne(r => r.url.endsWith('/confirmaciones/profesional/s-1/confirmar'))
      .flush({ codigo: 'conflicto', mensaje: 'El profesional ya respondió.' }, { status: 409, statusText: 'Conflict' });
    expect(error).toHaveBeenCalled();
    expect(component.enviando()).toBeNull();
  });

  it('avisos de agenda: se ven; «Visto», con el permiso de la Agenda, los quita de la lista', async () => {
    await montar(['perfil:leer'], [solicitud('s-1')], [AVISO, { ...AVISO, id: 'a-2', evento: 'profesional_escalada', para: 'supervision', detalle: '3 avisos al profesional sin respuesta.' }]);
    expect(raiz().querySelector('[data-aviso="a-1"]')?.textContent).toContain('Cita creada');
    expect(raiz().querySelector('[data-aviso="a-2"]')?.textContent).toContain('para supervisión');
    expect(raiz().querySelector('[data-visto]')).toBeNull();
    TestBed.resetTestingModule();
    await montar(['cita:leer']);
    raiz().querySelector<HTMLButtonElement>('[data-aviso="a-1"] [data-visto]')!.click();
    http.expectOne(r => r.url.endsWith('/agenda/avisos/a-1/visto')).flush({ visto: true });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-aviso="a-1"]')).toBeNull();
    expect(raiz().querySelector('[data-sin-avisos]')).not.toBeNull();
  });

  it('lo que pide el cliente va aparte y primero, con su acción: «Reagendar» abre la cita y «Agendar de nuevo», al cliente', async () => {
    const pideCambio: AvisoAgendaVista = { ...AVISO, id: 'a-3', evento: 'cliente_pide_cambio', detalle: 'Reagendar con ella.' };
    const yaNoEstaba: AvisoAgendaVista = { ...AVISO, id: 'a-4', evento: 'confirmo_cita_no_vigente', citaId: 'cita-vieja' };
    await montar(['cita:leer'], [solicitud('s-1')], [pideCambio, yaNoEstaba, AVISO]);
    const bloque = raiz().querySelector('[data-bloque="avisos-cliente"]')!;
    expect(bloque.querySelector('[data-aviso="a-3"]')?.textContent).toContain('El cliente pide cambiar la cita');
    expect(bloque.querySelector('[data-aviso="a-4"]')?.textContent).toContain('Confirmó una cita ya liberada o cancelada');
    expect(bloque.querySelector('[data-aviso="a-1"]')).toBeNull();
    expect(raiz().querySelector('[data-bloque="avisos-agenda"] [data-aviso="a-1"]')).not.toBeNull();
    const ir = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    bloque.querySelector<HTMLButtonElement>('[data-aviso="a-3"] [data-accion-aviso]')!.click();
    expect(ir).toHaveBeenCalledWith(['/panel/agenda'], { queryParams: { cita: 'cita-s-1', fecha: '2026-11-04' } });
    const reponer = bloque.querySelector<HTMLButtonElement>('[data-aviso="a-4"] [data-accion-aviso]')!;
    expect(reponer.textContent).toContain('Agendar de nuevo');
    reponer.click();
    expect(ir).toHaveBeenCalledWith(['/panel/agenda'], { queryParams: { cliente: 'p-1', agendar: '1', fecha: '2026-11-04' } });
    TestBed.resetTestingModule();
    await montar(['perfil:leer'], [solicitud('s-1')], [pideCambio]);
    expect(raiz().querySelector('[data-accion-aviso]')).toBeNull();
  });

  it('sin botón «Actualizar»: lo que invalida otra pantalla se vuelve a pedir, y si falla la lista se queda', async () => {
    await montar(['cita:leer']);
    expect(raiz().textContent).not.toContain('Actualizar');
    TestBed.inject(AlmacenDatos).invalidar('confirmaciones');
    http
      .expectOne(r => r.url.endsWith('/confirmaciones/profesional') && r.method === 'GET')
      .flush({ codigo: 'caido', mensaje: 'Caído.' }, { status: 503, statusText: 'Error' });
    fixture.detectChanges();
    expect(fila('s-1')).toBeTruthy();
    expect(raiz().querySelector('[data-sin-actualizar]')?.textContent).toContain('No pudimos actualizar esta lista');
  });
});
