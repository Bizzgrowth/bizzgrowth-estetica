import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import type { PipelineChatwootVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import { AtencionPagina } from '../../core/shared/datos/atencion-pagina.service';
import { INTERVALO_MS } from '../../core/shared/datos/recurso';
import { PEDIR_CONTEXTO } from '../../core/shared/utilidades/paginas-chatwoot';
import { elegirOpcion, opcionesDelSelector } from '../../core/shared/components/selector/selector.testing';
import { ChatwootPipelineComponent, RUTA_TABLERO } from './chatwoot-pipeline.component';
import { ChatwootPipelineService, ENTORNO_CHATWOOT_PIPELINE, type EntornoChatwootPipeline } from './chatwoot-pipeline.service';

/**
 * Dashboard App «Pipeline asesoras» (`/chatwoot-pipeline`).
 *
 * Lo que se fija: del `postMessage` solo cuenta lo que llega con el origen
 * exacto de la bandeja y desde la ventana padre; la página pinta el ÚNICO
 * pipeline en el que está la persona, o «sin pipeline» (v-07); se la puede
 * llevar a una etapa de cualquier pipeline activo de su tipo; mover manda la
 * conversación, el pipeline y las etapas, NUNCA un id de persona; sin
 * `puedeMover` no hay formulario; se refresca sola cada 60 s salvo con una
 * etapa elegida sin enviar. Datos de ejemplo, sin personas reales.
 */

const CHATWOOT = 'https://chat.ejemplo.test';

const CONTACT_CENTER: PipelineVista = {
  id: 'p-1',
  nombre: 'Contact center',
  descripcion: null,
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 0,
  etapas: [
    { id: 'e-val', nombre: 'Asesoría', orden: 0, color: '#385897', provisional: true, resultado: null },
    { id: 'e-pago', nombre: 'Pendiente de pago', orden: 1, color: '#d97706', provisional: true, resultado: null },
  ],
};

const MARKETING: PipelineVista = {
  id: 'p-2',
  nombre: 'Marketing',
  descripcion: null,
  equipo: 'marketing',
  tipoPersona: 'lead',
  activo: true,
  orden: 1,
  etapas: [{ id: 'e-camp', nombre: 'Campaña', orden: 0, color: '#7c3aed', provisional: false, resultado: null }],
};

const VISTA: PipelineChatwootVista = {
  conversacionId: 41,
  persona: { tipo: 'lead', nombre: 'Persona Ejemplo', rutaCrm: '/panel/leads?ficha=l-1' },
  actual: { pipeline: CONTACT_CENTER, etapaId: 'e-val', desde: '2026-10-20T15:00:00.000Z' },
  pipelines: [CONTACT_CENTER],
  puedeMover: true,
};

describe('ChatwootPipelineComponent', () => {
  let fixture: ComponentFixture<ChatwootPipelineComponent>;
  /** Espías sueltos (no métodos: `unbound-method`). */
  let servicio: { vista: jasmine.Spy; mover: jasmine.Spy };
  let padre: { postMessage: jasmine.Spy };

  /** El «padre» es esta misma ventana: así un `MessageEvent` real puede traerla como `source`. */
  async function montar(vista: PipelineChatwootVista = VISTA): Promise<void> {
    servicio = { vista: jasmine.createSpy('vista'), mover: jasmine.createSpy('mover') };
    servicio.vista.and.returnValue(of(vista));
    servicio.mover.and.returnValue(of({ pipelineId: 'p-1', etapaId: 'e-pago', cambio: true, desde: '2026-10-22T16:00:00.000Z', pipelineAnteriorId: null }));
    padre = { postMessage: jasmine.createSpy('postMessage') };
    const entorno: EntornoChatwootPipeline = { origen: CHATWOOT, padre: window, conversacionDirecta: null };
    spyOn(window, 'postMessage').and.callFake(padre.postMessage);

    await TestBed.configureTestingModule({
      imports: [ChatwootPipelineComponent],
      providers: [
        { provide: ChatwootPipelineService, useValue: servicio },
        { provide: ENTORNO_CHATWOOT_PIPELINE, useValue: entorno },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ChatwootPipelineComponent);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  function contexto(id: unknown): string {
    return JSON.stringify({ event: 'appContext', data: { conversation: { id }, contact: { id: 99, phone_number: '+573900000000' }, currentAgent: { id: 1 } } });
  }

  /** El servicio de prueba responde en el acto (`of`): no hace falta esperar a los temporizadores de reintento. */
  function recibir(origin: string, data: string, source: MessageEventSource | null = window): void {
    window.dispatchEvent(new MessageEvent('message', { origin, data, source }));
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;

  it('pide el contexto a Chatwoot con su origen exacto', async () => {
    await montar();
    expect(padre.postMessage).toHaveBeenCalledWith(PEDIR_CONTEXTO, CHATWOOT);
  });

  it('ignora el postMessage de otro origen, aunque traiga la misma forma', async () => {
    await montar();
    recibir('https://chat.otro.test', contexto(41));
    expect(servicio.vista).not.toHaveBeenCalled();
    expect(fixture.componentInstance.estado()).toBe('esperando');
  });

  it('ignora el postMessage que no viene de la ventana padre', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41), null);
    expect(servicio.vista).not.toHaveBeenCalled();
  });

  it('con el contexto de Chatwoot, pinta el único pipeline donde está la persona, su etapa, y enlaza al tablero', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41));
    expect(servicio.vista).toHaveBeenCalledOnceWith(41);
    expect(raiz().querySelector('[data-prueba="nombre"]')?.textContent).toContain('Persona Ejemplo');
    const bloque = raiz().querySelector<HTMLElement>('[data-prueba="pipeline"][data-pipeline="p-1"]')!;
    expect(bloque.querySelector('[data-prueba="etapa-actual"]')?.textContent).toContain('Asesoría');
    expect(bloque.querySelector('[data-prueba="provisional"]')).not.toBeNull();
    expect(bloque.querySelector<HTMLAnchorElement>('[data-prueba="tablero"]')?.getAttribute('href')).toBe(`${RUTA_TABLERO}?pipeline=p-1`);
    expect(raiz().querySelectorAll('[data-prueba="pipeline"]').length).toBe(1);
    expect(raiz().querySelector('[data-prueba="sin-pipeline"]')).toBeNull();
  });

  it('sin pipeline lo dice, y deja ponerla en una etapa de cualquier pipeline activo de su tipo', async () => {
    await montar({ ...VISTA, actual: null, pipelines: [CONTACT_CENTER, MARKETING] });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="sin-pipeline"]')?.textContent).toContain('Sin pipeline');
    expect(raiz().querySelector('[data-prueba="pipeline"]')).toBeNull();
    const formulario = raiz().querySelector<HTMLFormElement>('[data-prueba="mover"]')!;
    expect(formulario.textContent).toContain('Poner en');
    const grupos = Array.from(formulario.querySelectorAll('app-grupo-opciones')).map(g => g.getAttribute('aria-label'));
    expect(grupos).toEqual(['Contact center', 'Marketing']);
    const etapas = () => opcionesDelSelector(formulario, 'app-selector[name="etapa"]').map(o => o.valor);
    expect(etapas()).toEqual(['', 'e-val', 'e-pago', 'e-camp']);
    expect(raiz().querySelector('[data-prueba="aviso-traslado"]')).toBeNull();

    elegirOpcion(formulario, 'app-selector[name="etapa"]', 'e-camp');
    fixture.detectChanges();
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(servicio.mover).toHaveBeenCalledOnceWith({ conversacion: 41, pipelineId: 'p-2', etapaId: 'e-camp', desdeEtapaId: null });
  });

  it('llevarla a una etapa de OTRO pipeline manda ese pipeline y la etapa que se veía, y avisa que sale del actual', async () => {
    await montar({ ...VISTA, pipelines: [CONTACT_CENTER, MARKETING] });
    servicio.mover.and.returnValue(of({ pipelineId: 'p-2', etapaId: 'e-camp', cambio: true, desde: '2026-10-22T16:00:00.000Z', pipelineAnteriorId: 'p-1' }));
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="aviso-traslado"]')?.textContent).toContain('la saca de Contact center');
    const formulario = raiz().querySelector<HTMLFormElement>('[data-prueba="mover"]')!;
    expect(opcionesDelSelector(formulario, 'app-selector[name="etapa"]').map(o => o.valor))
      .withContext('menos la etapa en la que ya está')
      .toEqual(['', 'e-pago', 'e-camp']);
    elegirOpcion(formulario, 'app-selector[name="etapa"]', 'e-camp');
    fixture.detectChanges();
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(servicio.mover).toHaveBeenCalledOnceWith({ conversacion: 41, pipelineId: 'p-2', etapaId: 'e-camp', desdeEtapaId: 'e-val' });
    expect(raiz().querySelector('[data-prueba="aviso"]')?.textContent).toContain('Salió de Contact center');
  });

  it('en un pipeline desactivado se ve dónde está y que está desactivado', async () => {
    await montar({ ...VISTA, actual: { ...VISTA.actual!, pipeline: { ...CONTACT_CENTER, activo: false } }, pipelines: [MARKETING] });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="desactivado"]')).not.toBeNull();
    expect(raiz().querySelector('[data-prueba="etapa-actual"]')?.textContent).toContain('Asesoría');
    expect(opcionesDelSelector(raiz(), 'app-selector[name="etapa"]').map(o => o.valor)).toEqual(['', 'e-camp']);
  });

  it('mover manda conversación, pipeline y etapas: nunca un id de persona', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41));
    const formulario = raiz().querySelector<HTMLFormElement>('[data-prueba="mover"]')!;
    expect(opcionesDelSelector(formulario, 'app-selector[name="etapa"]').map(o => o.valor)).toEqual(['', 'e-pago']);
    elegirOpcion(formulario, 'app-selector[name="etapa"]', 'e-pago');
    fixture.detectChanges();
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();

    expect(servicio.mover).toHaveBeenCalledOnceWith({ conversacion: 41, pipelineId: 'p-1', etapaId: 'e-pago', desdeEtapaId: 'e-val' });
    const cuerpo = servicio.mover.calls.mostRecent().args[0] as unknown as Record<string, unknown>;
    expect(Object.keys(cuerpo).sort()).toEqual(['conversacion', 'desdeEtapaId', 'etapaId', 'pipelineId']);
    expect(servicio.vista).toHaveBeenCalledTimes(2);
  });

  it('sin `puedeMover` no hay formulario para mover', async () => {
    await montar({ ...VISTA, puedeMover: false });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="mover"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="tablero"]')).not.toBeNull();
  });

  // CIERRE el backend no dice en qué pipeline de otro equipo está ni deja moverla.
  it('en un pipeline de otro equipo lo dice, sin nombrarlo, y no hay formulario para mover', async () => {
    await montar({ ...VISTA, actual: null, pipelines: [MARKETING], puedeMover: false, pipelineDeOtroEquipo: true });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="otro-equipo"]')?.textContent).toContain('otro equipo');
    expect(raiz().querySelector('[data-prueba="sin-pipeline"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="pipeline"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="mover"]')).toBeNull();
  });
});

describe('ChatwootPipelineComponent · se refresca sola', () => {
  /** La pestaña siempre visible y sin diálogos: el reloj lo maneja `tick`. */
  const atencion = { visible: () => true, dialogoAbierto: () => false, alVolver: new Subject<void>().asObservable() };
  let vista: jasmine.Spy;

  beforeEach(async () => {
    vista = jasmine.createSpy('vista').and.returnValue(of({ ...VISTA, persona: null, actual: null, pipelines: [] }));
    await TestBed.configureTestingModule({
      imports: [ChatwootPipelineComponent],
      providers: [
        { provide: ChatwootPipelineService, useValue: { vista, mover: jasmine.createSpy('mover') } },
        // Fuera de un iframe, con ?conversacion=41: carga sin esperar a Chatwoot.
        { provide: ENTORNO_CHATWOOT_PIPELINE, useValue: { origen: CHATWOOT, padre: null, conversacionDirecta: 41 } },
        { provide: AtencionPagina, useValue: atencion },
      ],
    }).compileComponents();
  });

  it('un contacto sin ficha aparece con su pipeline en el siguiente refresco; si falla, se queda lo que había', fakeAsync(() => {
    const f = TestBed.createComponent(ChatwootPipelineComponent);
    f.detectChanges();
    const raiz = f.nativeElement as HTMLElement;
    expect(raiz.textContent).toContain('Este contacto no está en el CRM');

    vista.and.returnValue(of(VISTA));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(vista).toHaveBeenCalledTimes(2);
    expect(raiz.querySelector('[data-prueba="nombre"]')?.textContent).toContain('Persona Ejemplo');

    vista.and.returnValue(throwError(() => ({ codigo: 'error_interno', mensaje: 'Caído [EJEMPLO]', detalles: [], solicitudId: null, estado: 502 })));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(raiz.querySelector('[data-prueba="nombre"]')?.textContent).toContain('Persona Ejemplo');
    expect(raiz.querySelector('[data-prueba="sin-actualizar"]')?.textContent).toContain('No pudimos actualizar el pipeline');
    f.destroy();
  }));

  it('con una etapa elegida sin enviar no refresca: no se le cambia la lista', fakeAsync(() => {
    vista.and.returnValue(of(VISTA));
    const f = TestBed.createComponent(ChatwootPipelineComponent);
    f.detectChanges();
    const raizF = f.nativeElement as HTMLElement;
    elegirOpcion(raizF, 'form[data-prueba="mover"] app-selector', 'e-pago');
    f.detectChanges();
    tick(INTERVALO_MS * 3);
    expect(vista).toHaveBeenCalledTimes(1);
    elegirOpcion(raizF, 'form[data-prueba="mover"] app-selector', '');
    f.detectChanges();
    tick(INTERVALO_MS);
    expect(vista).toHaveBeenCalledTimes(2);
    f.destroy();
  }));
});
