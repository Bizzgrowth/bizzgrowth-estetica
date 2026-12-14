import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, Router, convertToParamMap, provideRouter, type Route } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type {
  InterruptorVista,
  BloqueoAgendaIa,
  CalendarioAgendaIa,
  CambioHistorialAgendaIa,
  CodigoPermiso,
  ReservaAgendaIa,
  VistaAjustesAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';
import { hoyNegocio, sumarDias } from '../../../core/shared/utilidades/formato';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { AgendaIaComponent, DECISIONES_POR_ESTADO, lunesDe, rangoCalendario, textoCaducidad, vistaDe, type VistaAgendaIa } from './agenda-ia.component';

/**
 * `/panel/agenda/ia`: la pestaña «Lo que agenda la IA» de la Agenda, en tres partes: «Reservas»
 * (la asesora confirma), «Reglas y cupos» (interruptor en la cabecera, ajustes, horario base, calendario con bloqueo por
 * clic y bloqueos) e «Historial». Cada parte pide lo suyo una sola vez, al abrirla. Las peticiones pasan por el servicio
 * real y `HttpTestingController`: ninguna sale a la red. Los nombres son [EJEMPLO].
 */

const API = '/api/agenda-ia/';
/** Gestión del negocio: ve todo, decide las reservas y cambia las reglas. */
const ADMIN: CodigoPermiso[] = ['cita:leer', 'agenda-ia:ver', 'agenda-ia:administrar'];
/** La asesora: ve todo y decide las reservas; las reglas, quietas. */
const ASESORA: CodigoPermiso[] = ['cita:leer', 'agenda-ia:ver'];

function vista(activo: boolean): VistaAjustesAgendaIa {
  return {
    zona: 'America/Bogota',
    ajustes: { activo, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 14, caducidadHoras: 24, profesionalSinHorarioDisponible: true, horasLiberarCitas: 48, iaConfirma: false, abonoActivo: false, abonoDias: 2, abonoTipo: 'monto', abonoValor: 0, actualizadoPor: 'Admin [EJEMPLO]', actualizadoEn: '2026-10-27T15:00:00.000Z' },
    horario: [0, 1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: d >= 1 && d <= 5, inicio: '08:00', fin: '17:00', actualizadoPor: null, actualizadoEn: null })),
    // Relativos a hoy: uno pasado (no sale), cinco en los próximos 12 meses (4 a la vista y 1 plegado) y uno a 400 días (no sale).
    festivosNacionales: [-3, 5, 20, 40, 60, 90, 400].map(n => sumarDias(hoyNegocio(), n)),
    festivosConocidosHasta: '2027-01-01',
  };
}

const CALENDARIO: CalendarioAgendaIa = {
  zona: 'America/Bogota',
  activa: false,
  hoy: '2026-11-03',
  capacidad: 4,
  franjaMin: 60,
  festivosConocidosHasta: '2027-01-01',
  dias: [
    {
      fecha: '2026-11-04',
      diaSemana: 3,
      motivoDia: null,
      festivoNacional: false,
      bloqueoDia: null,
      franjas: [
        { inicio: '2026-11-04T09:00:00-05:00', fin: '2026-11-04T10:00:00-05:00', desde: '09:00', hasta: '10:00', ocupacion: 1, capacidad: 4, motivo: null, bloqueo: null },
        {
          inicio: '2026-11-04T10:00:00-05:00',
          fin: '2026-11-04T11:00:00-05:00',
          desde: '10:00',
          hasta: '11:00',
          ocupacion: 0,
          capacidad: 4,
          motivo: 'bloqueado',
          bloqueo: { id: 'b-franja', tipo: 'bloqueo', motivo: null },
        },
      ],
    },
  ],
};

const BLOQUEOS: BloqueoAgendaIa[] = [
  { id: 'b-1', fecha: '2026-11-20', desde: null, hasta: null, tipo: 'cierre', motivo: '[EJEMPLO] inventario', creadoPor: 'Admin [EJEMPLO]', creadoEn: '2026-10-27T15:00:00.000Z' },
];

/** CONTRATO-3 una apartada caduca 5 h después de ahora (salvo que la prueba diga otra cosa). */
function reserva(id: string, estado: ReservaAgendaIa['estado'], extra: Partial<ReservaAgendaIa> = {}): ReservaAgendaIa {
  return {
    id,
    inicio: '2026-11-04T09:00:00-05:00',
    fin: '2026-11-04T10:00:00-05:00',
    estado,
    escalada: estado === 'escalada',
    conversacionId: '412',
    servicio: 'Servicio [EJEMPLO]',
    leadId: null,
    clienteId: null,
    nota: null,
    creadaEn: '2026-11-03T12:00:00.000Z',
    decididaPor: null,
    decididaEn: null,
    caducaEn: estado === 'apartada' ? new Date(Date.now() + 5 * 3_600_000).toISOString() : null,
    motivoLiberacion: null,
    liberadaEn: null,
    ...extra,
  };
}

const HISTORIAL: CambioHistorialAgendaIa[] = [
  {
    id: 'h-1',
    accion: 'agenda_ia_ajustes_cambiados',
    recurso: 'agenda_ia_ajustes',
    recursoId: null,
    actor: 'Admin [EJEMPLO]',
    ocurridoEn: '2026-10-27T15:00:00.000Z',
    antes: { capacidadFranja: 4 },
    despues: { capacidadFranja: 2, origen: 'panel' },
  },
  {
    id: 'h-2',
    accion: 'agenda_ia_bloqueo_creado',
    recurso: 'agenda_ia_bloqueo',
    recursoId: 'b-1',
    actor: 'Admin [EJEMPLO]',
    ocurridoEn: '2026-10-27T14:00:00.000Z',
    antes: null,
    despues: { fecha: '2026-11-20', desde: '10:00', hasta: '11:00', tipo: 'bloqueo', origen: 'panel' },
  },
];

/** Lo que hace el CRM al confirmar la IA una cita (interruptores del negocio, pantalla «agenda-ia»). */
const AL_CONFIRMAR: InterruptorVista[] = [
  { clave: 'agenda_ia_cita_agendada', titulo: 'Marcar «cita-agendada» en Chatwoot', ayuda: 'La etiqueta.', encendido: true, editable: true, origen: 'crm', motivo: null, confirmar: null, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null },
  { clave: 'agenda_ia_llenar_ficha', titulo: 'Llenar los datos de la persona al confirmar', ayuda: 'Los datos.', encendido: false, editable: true, origen: 'crm', motivo: null, confirmar: { encender: 'Enviar.', apagar: 'Dejar.' }, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null },
];

describe('AgendaIaComponent ', () => {
  let fixture: ComponentFixture<AgendaIaComponent>;
  let component: AgendaIaComponent;
  let http: HttpTestingController;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: unknown;
  let exito: jasmine.Spy;
  let servicioInterruptores: { dePantalla: jasmine.Spy; cambiar: jasmine.Spy };

  /** Monta la pestaña en una parte (`?ver=`): por defecto «Reglas y cupos» para quien administra y «Reservas» para los demás. */
  async function montar(m: { permisos: CodigoPermiso[]; activo?: boolean; reservas?: ReservaAgendaIa[]; soloLectura?: boolean; ver?: VistaAgendaIa }): Promise<void> {
    const ver: VistaAgendaIa = m.ver ?? (m.permisos.includes('agenda-ia:administrar') ? 'reglas' : 'reservas');
    const parametros = convertToParamMap(ver === 'reservas' ? {} : { ver });
    respuestaDialogo = undefined;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    exito = jasmine.createSpy('exito');
    servicioInterruptores = { dePantalla: jasmine.createSpy('dePantalla').and.returnValue(of(AL_CONFIRMAR)), cambiar: jasmine.createSpy('cambiar').and.returnValue(of(AL_CONFIRMAR)) };
    await TestBed.configureTestingModule({
      imports: [AgendaIaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { data: {}, queryParamMap: parametros }, queryParamMap: of(parametros) } },
        { provide: NotificadorService, useValue: { exito, error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        { provide: InterruptoresService, useValue: servicioInterruptores },
        // `usuario`, `cuentaActiva` y `cuentaId` los lee la caché de datos (va por usuario y cuenta).
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => m.permisos.includes(permiso),
            soloLectura: () => m.soloLectura === true,
            usuario: signal({ id: 'u-1', permisos: m.permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideComponent(AgendaIaComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AgendaIaComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    // Los ajustes, siempre (el interruptor y el aviso de caducidad de las reservas).
    pedido('ajustes').flush(vista(m.activo ?? false));
    if (ver === 'reglas') flushReglas();
    if (ver === 'reservas') flushReservas(m.reservas);
    if (ver === 'historial') pedido('historial').flush(HISTORIAL);
    await refrescar();
  }

  /** Lo que pide «Reglas y cupos» al abrirse: calendario, bloqueos y sus dos bloques (cada uno con su propia prueba). */
  function flushReglas(): void {
    pedido('calendario').flush(CALENDARIO);
    pedido('bloqueos').flush(BLOQUEOS);
    // «Reglas por servicio» (su propia prueba: reglas-servicio.component.spec.ts).
    pedido('servicios').flush([]);
    // «Profesionales sin horario cargado» (su propia prueba: profesional-sin-horario.component.spec.ts).
    pedido('profesionales-sin-horario').flush({ profesionalSinHorarioDisponible: true, profesionales: [], servicios: [] });
  }

  /** Lo que pide «Reservas» al abrirse. */
  function flushReservas(lista?: ReservaAgendaIa[]): void {
    // «Lista de espera» (su propia prueba: lista-espera.component.spec.ts).
    pedido('lista-espera').flush({ ajustes: { activa: false, iaAvisa: false, vigenciaDias: 30 }, entradas: [] });
    pedido('reservas').flush(lista ?? [reserva('r-1', 'apartada'), reserva('r-2', 'confirmada'), reserva('r-3', 'escalada'), reserva('r-4', 'rechazada')]);
  }

  afterEach(() => http.verify());

  async function refrescar(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function pedido(ruta: string, metodo = 'GET'): TestRequest {
    return http.expectOne(r => r.url.endsWith(`${API}${ruta}`) && r.method === metodo);
  }

  /** Tras bloquear o desbloquear, la página vuelve a leer calendario y bloqueos (el historial, al abrirlo). */
  function recargasTrasBloquear(): void {
    pedido('calendario').flush(CALENDARIO);
    pedido('bloqueos').flush(BLOQUEOS);
  }

  /** El interruptor de la cabecera (un `mat-slide-toggle`): su botón con `role="switch"`. */
  function interruptor(): HTMLButtonElement {
    return uno<HTMLButtonElement>('[data-interruptor] button')!;
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const uno = <T extends HTMLElement = HTMLElement>(selector: string) => raiz().querySelector<T>(selector);

  function escribir(selector: string, valor: string, evento = 'input'): void {
    const campo = uno<HTMLInputElement>(selector)!;
    campo.value = valor;
    campo.dispatchEvent(new Event(evento));
  }

  it('apagada: lo dice en la cabecera, con el interruptor a la derecha (apagado) para quien administra', async () => {
    respuestaDialogo = undefined;
    await montar({ permisos: ADMIN });
    expect(uno('[data-estado-agenda-ia]')?.textContent).toContain('Apagada');
    expect(uno('.cabecera-tarjeta [data-interruptor]')).not.toBeNull();
    expect(interruptor().getAttribute('aria-checked')).toBe('false');
    expect(uno('[data-ultimo-cambio]')?.textContent).toContain('Admin [EJEMPLO]');
    // Solo los próximos: no la lista entera que el CRM conoce (hasta 2100).
    expect(raiz().querySelectorAll('[data-festivo]').length).toBe(4);
    expect(raiz().querySelectorAll('[data-festivo-resto]').length).toBe(1);
    expect(uno('[data-festivos-mas] summary')?.textContent?.trim()).toBe('Ver 1 más de los próximos 12 meses');
    expect(uno('[data-festivos-nacionales]')?.textContent).toContain('ya están cargados');
  });

  it('encender pide confirmación y manda solo activo:true; cancelar no manda nada', async () => {
    await montar({ permisos: ADMIN });
    respuestaDialogo = false;
    interruptor().click();
    await refrescar();
    http.expectNone(r => r.method === 'PATCH');
    // Cancelado, no queda pintado encendido.
    expect(interruptor().getAttribute('aria-checked')).toBe('false');
    respuestaDialogo = true;
    interruptor().click();
    expect(dialogo.open).toHaveBeenCalledTimes(2);
    const patch = pedido('ajustes', 'PATCH');
    expect(patch.request.body).toEqual({ activo: true });
    patch.flush(vista(true));
    pedido('calendario').flush(CALENDARIO);
    await refrescar();
    expect(uno('[data-estado-agenda-ia]')?.textContent).not.toContain('Apagada');
    expect(interruptor().getAttribute('aria-checked')).toBe('true');
  });

  it('apagar pregunta sin rojo (se vuelve a encender aquí); cancelar no manda nada', async () => {
    await montar({ permisos: ADMIN, activo: true });
    respuestaDialogo = false;
    interruptor().click();
    await refrescar();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    const datos = (dialogo.open.calls.mostRecent().args[1] as { data: { titulo: string; destructivo?: boolean; mensaje: string } }).data;
    expect(datos.titulo).toBe('Apagar la agenda de la IA');
    expect(datos.destructivo).toBeFalsy();
    expect(datos.mensaje).toContain('se conservan');
    http.expectNone(r => r.method === 'PATCH');
    expect(interruptor().getAttribute('aria-checked')).toBe('true');
    respuestaDialogo = true;
    interruptor().click();
    const patch = pedido('ajustes', 'PATCH');
    expect(patch.request.body).toEqual({ activo: false });
    patch.flush(vista(false));
    pedido('calendario').flush(CALENDARIO);
    await refrescar();
    expect(uno('[data-estado-agenda-ia]')?.textContent).toContain('Apagada');
  });

  it('al confirmar la IA una cita: la etiqueta «cita-agendada» y llenar los datos de la persona, debajo del interruptor de la IA', async () => {
    await montar({ permisos: ADMIN });
    expect(servicioInterruptores.dePantalla).toHaveBeenCalledWith('agenda-ia');
    const tarjeta = uno('[data-prueba="interruptores"][data-pantalla="agenda-ia"]')!;
    expect(tarjeta.querySelector('h2')?.textContent?.trim()).toBe('Al confirmar la IA una cita');
    expect(Array.from(tarjeta.querySelectorAll<HTMLElement>('[data-prueba="interruptor-panel"]')).map(f => f.dataset['clave'])).toEqual([
      'agenda_ia_cita_agendada',
      'agenda_ia_llenar_ficha',
    ]);
    // Va justo después de la tarjeta de «La IA agenda por WhatsApp».
    expect(uno('[data-bloque="interruptor"]')!.nextElementSibling?.tagName.toLowerCase()).toBe('app-interruptores');
  });

  it('sin administrar: se ve todo, sin interruptor, con los campos quietos y sin formulario de bloqueos', async () => {
    await montar({ permisos: ASESORA, ver: 'reglas' });
    expect(uno('[data-pantalla="agenda-ia"]')).toBeNull();
    expect(servicioInterruptores.dePantalla).not.toHaveBeenCalled();
    expect(uno('[data-interruptor]')).toBeNull();
    expect(uno<HTMLInputElement>('[data-campo="capacidadFranja"]')!.disabled).toBeTrue();
    expect(uno('[data-guardar-ajustes]')).toBeNull();
    expect(uno('[data-guardar-horario]')).toBeNull();
    expect(uno('[data-nuevo-bloqueo]')).toBeNull();
    expect(uno('[data-quitar-bloqueo]')).toBeNull();
    component.interruptor();
    component.bloquearDia('2026-11-04');
    expect(dialogo.open).not.toHaveBeenCalled();
    http.expectNone(r => r.method !== 'GET');
  });

  it('un rol de solo lectura ve las reservas, pero no decide ninguna', async () => {
    await montar({ permisos: ASESORA, soloLectura: true });
    expect(component.puedeDecidir).toBeFalse();
  });

  it('guardar ajustes manda solo lo que cambió', async () => {
    await montar({ permisos: ADMIN });
    escribir('[data-campo="capacidadFranja"]', '6');
    escribir('[data-campo="margenMin"]', '120');
    await refrescar();
    uno<HTMLButtonElement>('[data-guardar-ajustes]')!.click();
    const patch = pedido('ajustes', 'PATCH');
    expect(patch.request.body).toEqual({ capacidadFranja: 6 });
    patch.flush({ ...vista(false), ajustes: { ...vista(false).ajustes, capacidadFranja: 6 } });
    pedido('calendario').flush(CALENDARIO);
    expect(exito).toHaveBeenCalled();
  });

  it('horario del negocio: encender el sábado con su interruptor, poner sus horas y guardar esa fila', async () => {
    await montar({ permisos: ADMIN });
    expect(uno('#ia-horario-titulo')!.textContent!.trim()).toBe('Horario del negocio');
    const sabado = uno(`[data-horario="6"]`)!;
    expect(sabado.querySelector('[data-horario-activo]')!.tagName.toLowerCase()).toBe('mat-slide-toggle');
    const interruptor = sabado.querySelector<HTMLButtonElement>('[data-horario-activo] button')!;
    expect(interruptor.getAttribute('aria-checked')).toBe('false');
    interruptor.click();
    await refrescar();
    expect(interruptor.getAttribute('aria-checked')).toBe('true');
    const inicio = sabado.querySelector<HTMLInputElement>('[data-horario-inicio]')!;
    inicio.value = '09:00';
    inicio.dispatchEvent(new Event('change'));
    const fin = sabado.querySelector<HTMLInputElement>('[data-horario-fin]')!;
    fin.value = '13:00';
    fin.dispatchEvent(new Event('change'));
    await refrescar();
    sabado.querySelector<HTMLButtonElement>('[data-guardar-horario]')!.click();
    const put = pedido('horario/6', 'PUT');
    expect(put.request.body).toEqual({ activo: true, inicio: '09:00', fin: '13:00' });
    put.flush({ diaSemana: 6, activo: true, inicio: '09:00', fin: '13:00', actualizadoPor: 'Admin [EJEMPLO]', actualizadoEn: '2026-10-27T16:00:00.000Z' });
    pedido('ajustes').flush(vista(false));
    pedido('calendario').flush(CALENDARIO);
  });

  it('calendario: un clic bloquea la franja (POST) y otro la desbloquea (DELETE); después recarga (prueba 7)', async () => {
    await montar({ permisos: ADMIN });
    const pedidoCalendario = rangoCalendario('semana', hoyNegocio());
    expect(pedidoCalendario.dias).toBe(7);
    uno<HTMLButtonElement>('[data-franja="2026-11-04 09:00"]')!.click();
    const post = pedido('bloqueos', 'POST');
    expect(post.request.body).toEqual({ fecha: '2026-11-04', desde: '09:00', hasta: '10:00', tipo: 'bloqueo' });
    post.flush(BLOQUEOS[0]);
    recargasTrasBloquear();
    await refrescar();
    uno<HTMLButtonElement>('[data-franja="2026-11-04 10:00"]')!.click();
    pedido('bloqueos/b-franja', 'DELETE').flush({ eliminado: true });
    recargasTrasBloquear();
    await refrescar();
    uno<HTMLButtonElement>('[data-bloquear-dia]')!.click();
    const dia = pedido('bloqueos', 'POST');
    expect(dia.request.body).toEqual({ fecha: '2026-11-04', tipo: 'bloqueo' });
    dia.flush(BLOQUEOS[0]);
    recargasTrasBloquear();
  });

  it('vista mensual: pide seis semanas desde el lunes de la semana del día 1, y se navega mes a mes', async () => {
    await montar({ permisos: ADMIN });
    uno<HTMLButtonElement>('[data-vista="mes"]')!.click();
    const mes = pedido('calendario');
    const esperado = rangoCalendario('mes', hoyNegocio());
    expect(mes.request.params.get('dias')).toBe('42');
    expect(mes.request.params.get('desde')).toBe(esperado.desde);
    mes.flush(CALENDARIO);
    uno<HTMLButtonElement>('[data-siguiente]')!.click();
    const siguiente = pedido('calendario');
    expect(siguiente.request.params.get('desde')! > esperado.desde).toBeTrue();
    siguiente.flush(CALENDARIO);
  });

  it('días off, festivos y cierres: añadir un cierre con motivo y quitar uno', async () => {
    await montar({ permisos: ADMIN });
    escribir('[data-bloqueo-fecha]', '2026-11-27', 'change');
    elegirOpcion(raiz(), '[data-bloqueo-tipo]', 'cierre');
    escribir('[data-bloqueo-motivo]', '[EJEMPLO] fumigación');
    await refrescar();
    uno<HTMLButtonElement>('[data-crear-bloqueo]')!.click();
    const post = pedido('bloqueos', 'POST');
    expect(post.request.body).toEqual({ fecha: '2026-11-27', tipo: 'cierre', desde: null, hasta: null, motivo: '[EJEMPLO] fumigación' });
    post.flush(BLOQUEOS[0]);
    recargasTrasBloquear();
    await refrescar();
    // Unas horas al revés no se pueden añadir.
    escribir('[data-bloqueo-fecha]', '2026-11-27', 'change');
    escribir('[data-bloqueo-desde]', '12:00', 'change');
    escribir('[data-bloqueo-hasta]', '10:00', 'change');
    await refrescar();
    expect(uno<HTMLButtonElement>('[data-crear-bloqueo]')!.disabled).toBeTrue();
    // Quitar un bloqueo de la lista pregunta en rojo; cancelado, no borra nada.
    respuestaDialogo = false;
    uno<HTMLButtonElement>('[data-quitar-bloqueo]')!.click();
    http.expectNone(r => r.method === 'DELETE');
    expect((dialogo.open.calls.mostRecent().args[1] as { data: { destructivo?: boolean } }).data.destructivo).toBeTrue();
    respuestaDialogo = true;
    uno<HTMLButtonElement>('[data-quitar-bloqueo]')!.click();
    pedido('bloqueos/b-1', 'DELETE').flush({ eliminado: true });
    recargasTrasBloquear();
  });

  it('reservas: cada estado con sus botones; la asesora confirma y la fila se actualiza', async () => {
    await montar({ permisos: ASESORA });
    const botones = (id: string) => Array.from(uno(`[data-reserva="${id}"]`)!.querySelectorAll<HTMLElement>('[data-decidir]')).map(b => b.dataset.decidir);
    expect(botones('r-1')).toEqual([...DECISIONES_POR_ESTADO.apartada]);
    expect(botones('r-2')).toEqual(['liberar']);
    expect(botones('r-3')).toEqual(['confirmar', 'rechazar']);
    expect(botones('r-4')).toEqual([]);
    uno(`[data-reserva="r-1"]`)!.querySelector<HTMLButtonElement>('[data-decidir="confirmar"]')!.click();
    const post = pedido('reservas/r-1/confirmar', 'POST');
    expect(post.request.body).toEqual({});
    post.flush({ ...reserva('r-1', 'confirmada'), decididaPor: 'Asesora [EJEMPLO]', decididaEn: '2026-11-03T13:00:00.000Z' });
    await refrescar();
    expect(uno(`[data-reserva="r-1"]`)!.dataset.estado).toBe('confirmada');
    expect(uno(`[data-reserva="r-1"]`)!.textContent).toContain('Asesora [EJEMPLO]');
    // Confirmar no pregunta; rechazar sí, en rojo, y cancelado no manda nada.
    expect(dialogo.open).not.toHaveBeenCalled();
    respuestaDialogo = false;
    uno(`[data-reserva="r-3"]`)!.querySelector<HTMLButtonElement>('[data-decidir="rechazar"]')!.click();
    http.expectNone(r => r.method === 'POST');
    const datos = (dialogo.open.calls.mostRecent().args[1] as { data: { titulo: string; destructivo?: boolean } }).data;
    expect(datos.titulo).toBe('Rechazar la reserva');
    expect(datos.destructivo).toBeTrue();
    respuestaDialogo = true;
    uno(`[data-reserva="r-3"]`)!.querySelector<HTMLButtonElement>('[data-decidir="rechazar"]')!.click();
    pedido('reservas/r-3/rechazar', 'POST').flush({ ...reserva('r-3', 'rechazada'), decididaPor: 'Asesora [EJEMPLO]', decididaEn: '2026-11-03T13:05:00.000Z' });
  });

  it('quién pidió primero: «Pedida» lleva el segundo exacto y el orden de llegada dentro de la misma franja', async () => {
    const segunda = reserva('r-8', 'apartada', { conversacionId: '502', creadaEn: '2026-11-03T12:00:04.200Z' });
    const primera = reserva('r-7', 'confirmada', { conversacionId: '501', creadaEn: '2026-11-03T12:00:03.900Z' });
    const otraFranja = reserva('r-9', 'apartada', { inicio: '2026-11-05T09:00:00-05:00', fin: '2026-11-05T10:00:00-05:00' });
    await montar({ permisos: ASESORA, reservas: [segunda, primera, otraFranja] });
    const pedida = (id: string) => uno(`[data-reserva="${id}"] [data-pedida]`)!;
    expect(pedida('r-7').textContent).toMatch(/07:00:03/);
    expect(pedida('r-8').textContent).toMatch(/07:00:04/);
    expect(pedida('r-7').querySelector('[data-orden-franja]')?.textContent?.trim()).toBe('1.º de 2 en esta franja');
    expect(pedida('r-8').querySelector('[data-orden-franja]')?.textContent?.trim()).toBe('2.º de 2 en esta franja');
    expect(pedida('r-9').querySelector('[data-orden-franja]')).toBeNull();
  });

  it('caducidad (CONTRATO-3): la apartada dice cuánto le queda; la caducada lo dice en «Decidida»', async () => {
    const caducada = reserva('r-5', 'liberada', { motivoLiberacion: 'caducada', liberadaEn: '2026-11-04T12:05:00.000Z' });
    const porElAgente = reserva('r-6', 'liberada', { motivoLiberacion: 'agente', liberadaEn: '2026-11-04T12:10:00.000Z' });
    await montar({ permisos: ASESORA, reservas: [reserva('r-1', 'apartada'), reserva('r-2', 'confirmada'), reserva('r-3', 'escalada'), caducada, porElAgente] });
    const fila = (id: string) => uno(`[data-reserva="${id}"]`)!;
    expect(fila('r-1').querySelector('[data-caduca]')?.textContent?.trim()).toBe('Caduca en 5 h');
    expect(fila('r-1').querySelector('[data-caduca]')?.getAttribute('title')).toContain('Caduca el ');
    for (const id of ['r-2', 'r-3', 'r-5']) expect(fila(id).querySelector('[data-caduca]')).withContext(id).toBeNull();
    expect(fila('r-5').querySelector('[data-motivo-liberacion="caducada"]')?.textContent).toContain('Caducó sin confirmar');
    expect(fila('r-5').querySelectorAll('[data-decidir]').length).toBe(0);
    expect(fila('r-6').querySelector('[data-motivo-liberacion="agente"]')?.textContent).toContain('La liberó la IA');
    expect(uno('[data-ayuda-caducidad]')?.textContent).toContain('24 h se libera sola');
  });

  it('caducidad: el ajuste se guarda solo si cambió y la asesora lo ve quieto', async () => {
    await montar({ permisos: ADMIN });
    escribir('[data-campo="caducidadHoras"]', '48');
    await refrescar();
    uno<HTMLButtonElement>('[data-guardar-ajustes]')!.click();
    const patch = pedido('ajustes', 'PATCH');
    expect(patch.request.body).toEqual({ caducidadHoras: 48 });
    patch.flush({ ...vista(false), ajustes: { ...vista(false).ajustes, caducidadHoras: 48 } });
    pedido('calendario').flush(CALENDARIO);
    await refrescar();
    expect(uno<HTMLInputElement>('[data-campo="caducidadHoras"]')!.value).toBe('48');
  });

  it('«La IA confirma las citas»: encender pide confirmación en rojo con lo que cambia; cancelar no manda nada; apagar no pregunta', async () => {
    await montar({ permisos: ADMIN });
    const toggle = () => uno<HTMLButtonElement>('[data-interruptor-ia-confirma] button')!;
    expect(uno('[data-estado-ia-confirma]')?.textContent).toContain('una asesora confirma');
    respuestaDialogo = false;
    toggle().click();
    await refrescar();
    http.expectNone(r => r.method === 'PATCH');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    const datos = dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('sin que una asesora la revise');
    respuestaDialogo = true;
    toggle().click();
    const patch = pedido('ajustes', 'PATCH');
    expect(patch.request.body).toEqual({ iaConfirma: true });
    patch.flush({ ...vista(false), ajustes: { ...vista(false).ajustes, iaConfirma: true } });
    await refrescar();
    expect(uno('[data-estado-ia-confirma]')?.textContent).toContain('Encendido');
    dialogo.open.calls.reset();
    toggle().click();
    expect(dialogo.open).not.toHaveBeenCalled();
    pedido('ajustes', 'PATCH').flush(vista(false));
    await refrescar();
  });

  it('horas para liberar citas: subirlas se guarda directo; bajarlas pide confirmación porque suelta cupos', async () => {
    await montar({ permisos: ADMIN });
    escribir('[data-campo="horasLiberarCitas"]', '72');
    await refrescar();
    uno<HTMLButtonElement>('[data-guardar-ajustes]')!.click();
    expect(dialogo.open).not.toHaveBeenCalled();
    const subir = pedido('ajustes', 'PATCH');
    expect(subir.request.body).toEqual({ horasLiberarCitas: 72 });
    subir.flush({ ...vista(false), ajustes: { ...vista(false).ajustes, horasLiberarCitas: 72 } });
    pedido('calendario').flush(CALENDARIO);
    await refrescar();
    escribir('[data-campo="horasLiberarCitas"]', '24');
    await refrescar();
    respuestaDialogo = false;
    uno<HTMLButtonElement>('[data-guardar-ajustes]')!.click();
    expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeTrue();
    http.expectNone(r => r.method === 'PATCH');
    respuestaDialogo = true;
    uno<HTMLButtonElement>('[data-guardar-ajustes]')!.click();
    expect(pedido('ajustes', 'PATCH').request.body).toEqual({ horasLiberarCitas: 24 });
  });

  it('caducidad: en «Reservas» la ayuda dice cuánto dura una apartada', async () => {
    await montar({ permisos: ASESORA });
    expect(uno('[data-ayuda-caducidad]')?.textContent).toContain('24 h');
  });

  it('caducidad: sin administrar, el campo está quieto', async () => {
    await montar({ permisos: ASESORA, ver: 'reglas' });
    expect(uno<HTMLInputElement>('[data-campo="caducidadHoras"]')!.disabled).toBeTrue();
  });

  it('historial: la caducidad sale como «Caducidad automática» con sus horas', async () => {
    await montar({ permisos: ADMIN, ver: 'historial' });
    const casilla = uno<HTMLInputElement>('[data-alcance-todo]')!;
    casilla.checked = true;
    casilla.dispatchEvent(new Event('change'));
    pedido('historial').flush([
      {
        id: 'h-9',
        accion: 'agenda_ia_reserva_liberada',
        recurso: 'agenda_ia_reserva',
        recursoId: 'r-5',
        actor: 'Caducidad automática',
        ocurridoEn: '2026-11-04T12:05:00.000Z',
        antes: { estado: 'apartada' },
        despues: { estado: 'liberada', motivo: 'caducada', origen: 'sistema', caducidadHoras: 24 },
      },
    ]);
    await refrescar();
    const fila = uno('[data-cambio="agenda_ia_reserva_liberada"]')!;
    expect(fila.textContent).toContain('Caducidad automática');
    expect(fila.textContent).toContain('nadie confirmó en 24 h');
  });

  it('sin botón «Actualizar»; las reservas se vuelven a pedir al invalidar y el filtro pide su estado', async () => {
    await montar({ permisos: ASESORA });
    expect(uno('[data-actualizar]')).toBeNull();
    TestBed.inject(AlmacenDatos).invalidar('agenda-ia');
    pedido('reservas').flush([reserva('r-1', 'confirmada')]);
    await refrescar();
    expect(uno('[data-reserva="r-1"]')!.dataset.estado).toBe('confirmada');
    elegirOpcion(raiz(), '[data-filtro-reservas]', 'escalada');
    fixture.detectChanges();
    const porEstado = pedido('reservas');
    expect(porEstado.request.params.get('estado')).toBe('escalada');
    porEstado.flush([]);
  });

  it('si la primera lectura de las reservas falla, «Reintentar» vuelve a pedirlas', async () => {
    await montar({ permisos: ASESORA });
    elegirOpcion(raiz(), '[data-filtro-reservas]', 'apartada');
    fixture.detectChanges();
    pedido('reservas').flush({ codigo: 'error', mensaje: 'Falló el servidor', detalles: [], solicitudId: null }, { status: 500, statusText: 'Error' });
    await refrescar();
    const bloque = uno('[data-bloque="reservas"]') ?? raiz();
    const reintentar = Array.from(bloque.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('Reintentar'))!;
    reintentar.click();
    pedido('reservas').flush([reserva('r-1', 'apartada')]);
  });

  it('una sola pantalla en tres partes; cada una pide lo suyo una sola vez, al abrirla', async () => {
    await montar({ permisos: ADMIN });
    expect(uno('[data-bloque="reservas"]')).toBeNull();
    expect(uno('[data-parte="reglas"]')!.getAttribute('aria-pressed')).toBe('true');
    uno<HTMLButtonElement>('[data-parte="reservas"]')!.click();
    fixture.detectChanges();
    flushReservas();
    await refrescar();
    expect(uno('[data-bloque="reservas"]')).not.toBeNull();
    expect(uno<HTMLElement>('[data-parte-contenido="reglas"]')!.hidden).toBeTrue();
    uno<HTMLButtonElement>('[data-parte="historial"]')!.click();
    fixture.detectChanges();
    pedido('historial').flush(HISTORIAL);
    await refrescar();
    // Volver a una parte ya abierta no repite sus lecturas (`afterEach` comprueba que no quede ninguna).
    uno<HTMLButtonElement>('[data-parte="reglas"]')!.click();
    await refrescar();
    expect(uno<HTMLElement>('[data-parte-contenido="reglas"]')!.hidden).toBeFalse();
    expect(uno<HTMLElement>('[data-parte-contenido="reservas"]')!.hidden).toBeTrue();
  });

  it('los enlaces de antes a «Reglas de la agenda de la IA» llegan con ?ver=reglas y abren esa parte', async () => {
    await montar({ permisos: ASESORA, ver: 'reglas' });
    expect(uno('[data-parte="reglas"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(uno('[data-bloque="interruptor"]')).not.toBeNull();
    expect(vistaDe('reglas')).toBe('reglas');
    expect(vistaDe('otra')).toBe('reservas');
    expect(vistaDe(null)).toBe('reservas');
  });

  it('historial: quién, cuándo y qué cambió; «Incluir reservas» pide el alcance completo', async () => {
    await montar({ permisos: ADMIN, ver: 'historial' });
    const filas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-cambio]'));
    expect(filas.length).toBe(2);
    expect(filas[0].textContent).toContain('Admin [EJEMPLO]');
    expect(filas[0].textContent).toContain('cupo por franja 4 → 2');
    expect(filas[1].textContent).toContain('bloqueo el 2026-11-20 10:00–11:00');
    const casilla = uno<HTMLInputElement>('[data-alcance-todo]')!;
    casilla.checked = true;
    casilla.dispatchEvent(new Event('change'));
    const todo = pedido('historial');
    expect(todo.request.params.get('alcance')).toBe('todo');
    todo.flush(HISTORIAL);
  });
});

describe('textoCaducidad (CONTRATO-3)', () => {
  it('minutos, horas o días; pasada la hora, «se libera en la próxima revisión»', () => {
    const ahora = Date.parse('2026-11-03T12:00:00.000Z');
    const en = (ms: number) => new Date(ahora + ms).toISOString();
    expect(textoCaducidad(en(30 * 60_000), ahora)).toBe('Caduca en 30 min');
    expect(textoCaducidad(en(59 * 60_000), ahora)).toBe('Caduca en 59 min');
    expect(textoCaducidad(en(59 * 60_000 + 1), ahora)).toBe('Caduca en 1 h');
    expect(textoCaducidad(en(60 * 60_000), ahora)).toBe('Caduca en 1 h');
    expect(textoCaducidad(en(24 * 3_600_000), ahora)).toBe('Caduca en 24 h');
    expect(textoCaducidad(en(72 * 3_600_000), ahora)).toBe('Caduca en 3 días');
    expect(textoCaducidad(en(0), ahora)).toBe('Caducada: se libera en la próxima revisión');
    expect(textoCaducidad('no-es-fecha', ahora)).toBe('');
  });
});

describe('lunesDe y rangoCalendario ', () => {
  it('la semana empieza el lunes; el mes, el lunes de la semana del día 1', () => {
    expect(lunesDe('2026-11-04')).toBe('2026-11-02');
    expect(lunesDe('2026-11-02')).toBe('2026-11-02');
    expect(lunesDe('2026-11-08')).toBe('2026-11-02');
    expect(rangoCalendario('semana', '2026-11-04')).toEqual({ desde: '2026-11-02', dias: 7 });
    expect(rangoCalendario('mes', '2026-11-20')).toEqual({ desde: '2026-10-26', dias: 42 });
  });
});

describe('ruta «Lo que agenda la IA»', () => {
  const buscar = (lista: Route[], ruta: string): Route | undefined =>
    lista.reduce<Route | undefined>((hallada, r) => hallada ?? (r.path === ruta ? r : buscar(r.children ?? [], ruta)), undefined);

  it('es una pestaña de la Agenda, con la guarda del módulo', () => {
    expect(buscar(routes, 'agenda/ia')?.canActivate?.length).toBe(1);
  });

  it('las rutas de antes redirigen: «Agenda de la IA» a la pestaña y sus reglas a «Reglas y cupos»', () => {
    expect(buscar(routes, 'agenda-ia')?.redirectTo).toBe('/panel/agenda/ia');
    expect(buscar(routes, 'agenda-ia/reglas')?.redirectTo).toBe('/panel/agenda/ia?ver=reglas');
  });
});

describe('«Lo que agenda la IA» sin su permiso', () => {
  it('vuelve a «Citas» sin pedir nada', async () => {
    await TestBed.configureTestingModule({
      imports: [AgendaIaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        {
          provide: SesionService,
          useValue: { puede: (p: CodigoPermiso) => p === 'cita:leer', soloLectura: () => false, usuario: signal({ id: 'u-1', permisos: ['cita:leer'] }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    }).compileComponents();
    const ir = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    const fixture = TestBed.createComponent(AgendaIaComponent);
    fixture.detectChanges();
    expect(ir).toHaveBeenCalledWith('/panel/agenda');
    expect(fixture.nativeElement.querySelector('[data-partes]')).toBeNull();
    TestBed.inject(HttpTestingController).verify();
  });
});
