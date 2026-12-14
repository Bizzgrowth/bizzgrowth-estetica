import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { SKIP_SPINNER } from '../../core/interceptors/spinner/spinner-context.token';
import { AtencionPagina } from '../../core/shared/datos/atencion-pagina.service';
import { INTERVALO_MS } from '../../core/shared/datos/recurso';
import { ApiService, esErrorApi, type ErrorApi } from '../../core/shared/services/api.service';
import { SesionPerdida, SesionService } from '../../core/shared/services/sesion.service';
import { SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { ChatwootPromptIaComponent } from './chatwoot-prompt-ia.component';
import { ChatwootPromptIaService } from './chatwoot-prompt-ia.service';
import type { PromptIaVista } from './prompt-ia';

/**
 * «Instrucciones de la IA»: `/chatwoot-prompt-ia` (Dashboard App de
 * Chatwoot) y `/panel/prompt-ia`, de solo lectura.
 *
 * Lo que se fija: pinta las instrucciones por secciones, las reglas fijas en
 * tabla y el cerebro, sin ajustes del servidor ni nombres de variables; dice que cambiarlo no se hace desde
 * aquí; no tiene ningún control para cambiar nada; el texto del prompt se
 * pinta como texto (nunca HTML); sin sesión, la pantalla «inicia sesión» que
 * abre el login en otra pestaña y se recarga sola; con 403, el aviso de
 * permiso; y sin botón «Recargar», se refresca sola cada 60 s con la pestaña
 * visible. Datos inventados.
 */

function vistaDeEjemplo(cambios: Partial<PromptIaVista> = {}): PromptIaVista {
  const conteo = { VIGENTE: 100, 'POR CONFIRMAR': 118, CONTRADICTORIA: 11 };
  return {
    consultadoEn: '2026-10-25T20:00:00.000Z',
    generadoEn: '2026-10-25T20:00:00.000Z',
    sha: 'd840329',
    shaMotivo: null,
    modelo: { modo: 'produccion', nombre: 'agente', nota: 'Alias del gateway [EJEMPLO].' },
    cerebro: { cargado: true, version: '0.1', huella: 'd7cc8a86541b', motivo: null, conteo: { piezas: conteo, reglas: conteo, preguntas: conteo, hechos: conteo } },
    prompt: {
      texto: 'Eres el asistente [EJEMPLO].\nREGLAS (obligatorias):\n1. Regla [EJEMPLO].',
      secciones: [
        { titulo: 'Presentación', texto: 'Eres el asistente [EJEMPLO].' },
        { titulo: 'Reglas', texto: 'REGLAS (obligatorias):\n1. Regla [EJEMPLO].' },
      ],
      ajustes: { tono: 'calido', costoAsesoriaCop: 300000 },
      marcadores: [{ marcador: '{{CEREBRO [EJEMPLO]}}', significado: 'Se arma en cada mensaje.' }],
      variantes: [{ condicion: 'Si conoce el nombre [EJEMPLO]', anade: ['10. Con nombre.'], quita: ['10. Sin nombre.'] }],
      despues: ['El historial [EJEMPLO].'],
    },
    reglas: [
      { titulo: 'Riesgo vital [EJEMPLO]', detalle: 'Pasa a una persona.', fuente: 'agente-ia/src/motor/reglas.ts', texto: 'Llama al 123 [EJEMPLO].' },
      { titulo: 'Guardas [EJEMPLO]', detalle: 'Textos fijos.', fuente: 'agente-ia/src/motor/guardas.ts', texto: null },
    ],
    cadenaMotor: [{ codigo: 'saludo', descripcion: 'Saludo.' }],
    interruptores: [
      { variable: 'AGENTE_LLM', valor: 'produccion', porDefecto: false, efecto: 'Modo del modelo.' },
      { variable: 'AGENTE_CEREBRO', valor: 'encendido', porDefecto: true, efecto: 'El cerebro.' },
      { variable: 'AGENTE_PIDE_PERSONA', valor: 'ofrecer', porDefecto: false, efecto: 'Pide una persona.' },
    ],
    interruptoresOmitidos: 0,
    ...cambios,
  };
}

const prohibido: ErrorApi = { codigo: 'prohibido', mensaje: 'No tienes permiso para esta acción.', detalles: [], solicitudId: null, estado: 403 };

/** La pestaña, manejada desde la prueba en vez de desde `document`. */
class AtencionFalsa {
  visibleAhora = true;
  private readonly volver = new Subject<void>();
  readonly alVolver = this.volver.asObservable();
  visible(): boolean {
    return this.visibleAhora;
  }
  dialogoAbierto(): boolean {
    return false;
  }
  ocultar(): void {
    this.visibleAhora = false;
  }
  mostrar(): void {
    this.visibleAhora = true;
    this.volver.next();
  }
}

describe('ChatwootPromptIaComponent', () => {
  let fixture: ComponentFixture<ChatwootPromptIaComponent>;
  let servicio: { vista: jasmine.Spy };

  async function montar(respuesta: () => ReturnType<ChatwootPromptIaService['vista']>, datosRuta: Record<string, unknown> | null = null): Promise<void> {
    servicio = { vista: jasmine.createSpy('vista').and.callFake(respuesta) };
    await TestBed.configureTestingModule({
      imports: [ChatwootPromptIaComponent],
      providers: [
        { provide: ChatwootPromptIaService, useValue: servicio },
        ...(datosRuta ? [{ provide: ActivatedRoute, useValue: { snapshot: { data: datosRuta } } }] : []),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ChatwootPromptIaComponent);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const uno = (prueba: string): HTMLElement | null => raiz().querySelector<HTMLElement>(`[data-prueba="${prueba}"]`);
  const todos = (prueba: string): HTMLElement[] => Array.from(raiz().querySelectorAll<HTMLElement>(`[data-prueba="${prueba}"]`));

  it('pinta el prompt por secciones, el resumen, el cerebro, las reglas fijas en tabla; sin ajustes del servidor', async () => {
    await montar(() => of(vistaDeEjemplo()));
    expect(uno('titulo')?.textContent).toContain('Lo que usa la IA ahora');
    expect(uno('version')?.textContent).toContain('Consultada a las');
    expect(uno('version')?.textContent).not.toContain('d840329');
    expect(todos('seccion').map(s => s.querySelector('h3')?.textContent?.trim())).toEqual(['Presentación', 'Reglas']);
    expect(todos('seccion')[1].querySelector('pre')?.textContent).toBe('REGLAS (obligatorias):\n1. Regla [EJEMPLO].');
    expect(uno('texto-completo')?.textContent).toBe(vistaDeEjemplo().prompt.texto);
    expect(uno('modelo')?.textContent).toContain('En producción');
    // Ni el alias técnico del modelo ni su nota de servidor, ni la huella del cerebro: no le dicen nada al negocio.
    expect(raiz().textContent).not.toContain('Alias del gateway');
    expect(uno('cerebro')?.textContent).toContain('Cargado (versión 0.1)');
    expect(uno('cerebro')?.textContent).not.toContain('d7cc8a86541b');
    expect(uno('ajustes')?.textContent).toContain('Cálido');
    expect(uno('ajustes')?.textContent).toContain('$300.000');
    expect(uno('conteo-cerebro')?.querySelectorAll('tbody tr').length).toBe(4);
    expect(uno('conteo-cerebro')?.textContent).toContain('118');
    expect(uno('reglas')?.tagName).toBe('TABLE');
    expect(todos('regla').length).toBe(2);
    expect(todos('regla')[0].textContent).toContain('Llama al 123 [EJEMPLO].');
    expect(uno('reglas')?.textContent).not.toContain('agente-ia/src');
    // Los ajustes del servidor y el orden interno de las reglas no se enseñan: el negocio no los puede cambiar.
    expect(uno('interruptores')).toBeNull();
    expect(raiz().textContent).not.toContain('Modo del modelo.');
    expect(raiz().textContent).not.toContain('Orden en que se aplican');
    // Sin nombres de variables del servidor ni la palabra «prompt» en pantalla.
    expect(raiz().textContent).not.toMatch(/AGENTE_|\bprompt\b/i);
    expect(uno('variantes')?.textContent).toContain('10. Con nombre.');
    expect(uno('marcadores')?.textContent).toContain('{{CEREBRO [EJEMPLO]}}');
    expect(uno('omitidos')).toBeNull();
  });

  // «Cerebro del negocio» (una línea) se estiraba a la altura de «Modelo» (un párrafo) y
  // quedaba con dos tercios vacíos. Cada dato del resumen mide lo que su contenido.
  it('en el resumen ningún dato se estira a la altura de su vecino', async () => {
    await montar(() => of(vistaDeEjemplo()));
    raiz().style.display = 'block';
    raiz().style.width = '900px';
    fixture.detectChanges();
    const datos = Array.from(raiz().querySelectorAll<HTMLElement>('.pi__resumen > div'));
    expect(datos.length).toBeGreaterThan(1);
    for (const dato of datos) {
      const caja = dato.getBoundingClientRect();
      const ultimo = (dato.lastElementChild as HTMLElement).getBoundingClientRect();
      const relleno = parseFloat(getComputedStyle(dato).paddingBottom) + parseFloat(getComputedStyle(dato).borderBottomWidth);
      expect(caja.bottom - ultimo.bottom - relleno).toBeLessThan(2);
    }
  });

  it('dice que es solo lectura y que cambiarlo no se hace desde aquí; no tiene ningún control para cambiar nada', async () => {
    await montar(() => of(vistaDeEjemplo()));
    expect(uno('solo-lectura')?.textContent).toContain('Solo lectura.');
    expect(uno('solo-lectura')?.textContent).toContain('no se hace desde aquí');
    expect(raiz().querySelectorAll('form, input, textarea, select, app-selector, [contenteditable]').length).toBe(0);
    // Ni siquiera «Recargar»: se refresca sola (decisión del usuario). El único botón es
    // «Copiar el prompt completo» (para el celular), que no cambia nada.
    expect(Array.from(raiz().querySelectorAll('button')).map(b => b.getAttribute('data-prueba'))).toEqual(['copiar-prompt']);
    expect(raiz().textContent).not.toContain('Recargar');
  });

  it('el texto del prompt se pinta como texto, nunca como HTML', async () => {
    const malicioso = '<img src="x" onerror="window.__inyectado = true"><b>negrita</b>';
    await montar(() =>
      of(vistaDeEjemplo({ prompt: { ...vistaDeEjemplo().prompt, texto: malicioso, secciones: [{ titulo: 'Presentación', texto: malicioso }] } })),
    );
    expect(raiz().querySelector('img')).toBeNull();
    expect(raiz().querySelector('.pi__texto b')).toBeNull();
    expect(todos('seccion')[0].querySelector('pre')?.textContent).toBe(malicioso);
  });

  it('sin cerebro, lo dice en llano (sin el nombre del interruptor) y no pinta el conteo', async () => {
    await montar(() =>
      of(vistaDeEjemplo({ cerebro: { cargado: false, version: null, huella: null, motivo: 'AGENTE_CEREBRO=apagado', conteo: null }, interruptoresOmitidos: 2 })),
    );
    expect(uno('cerebro')?.textContent).toContain('Sin cargar: la IA responde solo con las reglas fijas.');
    expect(uno('cerebro')?.textContent).not.toContain('AGENTE_CEREBRO');
    expect(uno('conteo-cerebro')).toBeNull();
  });

  it('sin sesión: la pantalla de inicio de sesión, que abre /entrar en otra pestaña y se recarga sola', async () => {
    const respuestas = [() => throwError(() => new SinSesion()), () => of(vistaDeEjemplo())];
    await montar(() => respuestas.shift()!());
    expect(uno('sin-sesion')).not.toBeNull();
    expect(uno('prompt')).toBeNull();
    const abrir = spyOn(window, 'open');
    uno('entrar')!.click();
    expect(abrir).toHaveBeenCalledWith('/entrar', '_blank', 'noopener');
    window.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', newValue: 'nuevo' }));
    fixture.detectChanges();
    expect(servicio.vista).toHaveBeenCalledTimes(2);
    expect(uno('prompt')).not.toBeNull();
  });

  it('un 401 también es «inicia sesión»', async () => {
    await montar(() => throwError(() => ({ ...prohibido, codigo: 'no_autenticado', estado: 401 })));
    expect(uno('sin-sesion')).not.toBeNull();
  });

  it('con 403, el aviso de permiso y nada del prompt', async () => {
    await montar(() => throwError(() => prohibido));
    expect(uno('error')).not.toBeNull();
    expect(uno('mensaje-error')?.textContent).toContain('no tiene permiso para ver las instrucciones de la IA');
    expect(uno('prompt')).toBeNull();
  });

  it('sin cuenta elegida, lo dice y ofrece abrir el CRM; con 502, el mensaje del servidor', async () => {
    await montar(() => throwError(() => ({ ...prohibido, codigo: 'validacion', estado: 422, detalles: [{ campo: 'cuenta', mensaje: 'Selecciona una cuenta.' }] })));
    expect(uno('mensaje-error')?.textContent).toContain('Elige en el CRM el negocio');
    expect(raiz().querySelector('a[href="/panel"]')).not.toBeNull();
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar(() => throwError(() => ({ ...prohibido, codigo: 'error_interno', estado: 502, mensaje: 'El agente de IA no responde. [EJEMPLO]' })));
    expect(uno('mensaje-error')?.textContent).toContain('El agente de IA no responde. [EJEMPLO]');
  });

  it('«Reintentar» de un error vuelve a pedir', async () => {
    const respuestas = [() => throwError(() => ({ ...prohibido, codigo: 'error_interno', estado: 502, mensaje: 'Caído [EJEMPLO]' })), () => of(vistaDeEjemplo())];
    await montar(() => respuestas.shift()!());
    expect(uno('error')).not.toBeNull();
    Array.from(raiz().querySelectorAll('button')).find(b => b.textContent?.includes('Reintentar'))!.click();
    fixture.detectChanges();
    expect(servicio.vista).toHaveBeenCalledTimes(2);
    expect(uno('prompt')).not.toBeNull();
  });

  it('dentro de Chatwoot ocupa la ventana; en el panel (data.enPanel) fluye con el layout', async () => {
    await montar(() => of(vistaDeEjemplo()));
    expect(raiz().classList.contains('en-panel')).toBeFalse();
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar(() => of(vistaDeEjemplo()), { enPanel: true });
    expect(raiz().classList.contains('en-panel')).toBeTrue();
  });
});

describe('ChatwootPromptIaComponent · se refresca sola (sin «Recargar»)', () => {
  let atencion: AtencionFalsa;
  let vista: jasmine.Spy;
  let respuestas: (() => ReturnType<ChatwootPromptIaService['vista']>)[];

  beforeEach(async () => {
    atencion = new AtencionFalsa();
    respuestas = [];
    vista = jasmine.createSpy('vista').and.callFake(() => respuestas.shift()!());
    await TestBed.configureTestingModule({
      imports: [ChatwootPromptIaComponent],
      providers: [
        { provide: ChatwootPromptIaService, useValue: { vista } },
        { provide: AtencionPagina, useValue: atencion },
      ],
    }).compileComponents();
  });

  const crear = () => {
    const f = TestBed.createComponent(ChatwootPromptIaComponent);
    f.detectChanges();
    return f;
  };
  const en = (f: ComponentFixture<ChatwootPromptIaComponent>, prueba: string) =>
    (f.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-prueba="${prueba}"]`);

  it('cada 60 s vuelve a pedir sin loader; si falla, deja lo que había y dice de cuándo es', fakeAsync(() => {
    const siguiente = new Subject<PromptIaVista>();
    respuestas.push(
      () => of(vistaDeEjemplo()),
      () => siguiente.asObservable(),
      () => throwError(() => ({ ...prohibido, codigo: 'error_interno', estado: 502, mensaje: 'Caído [EJEMPLO]' })),
    );
    const f = crear();
    expect(vista).toHaveBeenCalledTimes(1);

    tick(INTERVALO_MS);
    f.detectChanges();
    expect(vista).toHaveBeenCalledTimes(2);
    // El refresco va «en fondo»: sin el velo global de carga.
    expect(vista.calls.mostRecent().args).toEqual([true]);
    // Mientras llega, la vista anterior sigue y no sale el loader.
    expect(en(f, 'prompt')).not.toBeNull();
    expect(en(f, 'cargando')).toBeNull();
    siguiente.next(vistaDeEjemplo({ consultadoEn: '2026-10-25T21:30:00.000Z' }));
    siguiente.complete();
    f.detectChanges();
    expect(en(f, 'version')?.textContent).toContain('4:30');

    tick(INTERVALO_MS);
    f.detectChanges();
    expect(vista).toHaveBeenCalledTimes(3);
    expect(en(f, 'prompt')).not.toBeNull();
    expect(en(f, 'error')).toBeNull();
    expect(en(f, 'sin-actualizar')?.textContent).toContain('No pudimos actualizar las instrucciones');
    f.destroy();
  }));

  it('con la pestaña oculta no pide; al volver a ella, sí', fakeAsync(() => {
    respuestas.push(() => of(vistaDeEjemplo()), () => of(vistaDeEjemplo({ consultadoEn: '2026-10-25T21:30:00.000Z' })));
    const f = crear();
    atencion.ocultar();
    tick(INTERVALO_MS * 3);
    expect(vista).toHaveBeenCalledTimes(1);
    atencion.mostrar();
    f.detectChanges();
    expect(vista).toHaveBeenCalledTimes(2);
    expect(en(f, 'version')?.textContent).toContain('4:30');
    f.destroy();
  }));

  it('sin sesión deja de pedir hasta que vuelve la sesión', fakeAsync(() => {
    respuestas.push(() => throwError(() => new SinSesion()));
    const f = crear();
    expect(en(f, 'sin-sesion')).not.toBeNull();
    tick(INTERVALO_MS * 3);
    expect(vista).toHaveBeenCalledTimes(1);
    f.destroy();
  }));
});

describe('ChatwootPromptIaService', () => {
  let api: { get: jasmine.Spy };
  let sesion: { token: jasmine.Spy; refresco: jasmine.Spy; renovar: jasmine.Spy; limpiar: jasmine.Spy };

  /** Un token con la forma de un JWT y su `exp`. */
  const token = (segundos: number) => `x.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + segundos }))}.y`;

  function servicio(): ChatwootPromptIaService {
    api = { get: jasmine.createSpy('get').and.returnValue(of(vistaDeEjemplo())) };
    sesion = {
      token: jasmine.createSpy('token'),
      refresco: jasmine.createSpy('refresco'),
      renovar: jasmine.createSpy('renovar'),
      limpiar: jasmine.createSpy('limpiar'),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: api },
        { provide: SesionService, useValue: sesion },
      ],
    });
    return TestBed.inject(ChatwootPromptIaService);
  }

  it('sin token: SinSesion sin llamar a la API', () => {
    const s = servicio();
    sesion.token.and.returnValue(null);
    let error: unknown = null;
    s.vista().subscribe({ error: (e: unknown) => (error = e) });
    expect(error instanceof SinSesion).toBeTrue();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('con sesión: GET prompt-agente, sin cuerpo ni parámetros', () => {
    const s = servicio();
    sesion.token.and.returnValue(token(3600));
    let vista: PromptIaVista | null = null;
    s.vista().subscribe(v => (vista = v));
    expect(api.get).toHaveBeenCalledOnceWith('prompt-agente');
    expect(vista).not.toBeNull();
  });

  it('con el token por vencer y sin refresco: SinSesion; si la API rechaza la renovación, también', () => {
    const s = servicio();
    sesion.token.and.returnValue(token(5));
    sesion.refresco.and.returnValue(null);
    let error: unknown = null;
    s.vista().subscribe({ error: (e: unknown) => (error = e) });
    expect(error instanceof SinSesion).toBeTrue();

    sesion.refresco.and.returnValue('refresco');
    sesion.renovar.and.returnValue(throwError(() => new SesionPerdida()));
    error = null;
    s.vista().subscribe({ error: (e: unknown) => (error = e) });
    expect(error instanceof SinSesion).toBeTrue();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('con el token por vencer y el servidor sin responder: el fallo pasa tal cual y la sesión no se borra', () => {
    const s = servicio();
    sesion.token.and.returnValue(token(5));
    sesion.refresco.and.returnValue('refresco');
    const caido = new HttpErrorResponse({ status: 503 });
    sesion.renovar.and.returnValue(throwError(() => caido));
    let error: unknown = null;
    s.vista().subscribe({ error: (e: unknown) => (error = e) });
    expect(error).toBe(caido);
    expect(sesion.limpiar).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('en fondo (el refresco automático) va sin el velo global de carga, con los errores como `ApiService`', () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ApiService, useValue: { get: jasmine.createSpy('get') } },
        { provide: SesionService, useValue: { token: () => token(3600), refresco: () => null } },
      ],
    });
    const s = TestBed.inject(ChatwootPromptIaService);
    const http = TestBed.inject(HttpTestingController);
    let error: unknown = null;
    s.vista(true).subscribe({ error: (e: unknown) => (error = e) });
    const peticion = http.expectOne(r => r.url.endsWith('prompt-agente'));
    expect(peticion.request.context.get(SKIP_SPINNER)).toBeTrue();
    peticion.flush({ codigo: 'prohibido', mensaje: 'Sin permiso [EJEMPLO].', detalles: [], solicitudId: null }, { status: 403, statusText: 'Forbidden' });
    expect(esErrorApi(error)).toBeTrue();
    expect((error as ErrorApi).estado).toBe(403);
    expect((error as ErrorApi).mensaje).toBe('Sin permiso [EJEMPLO].');
    http.verify();
  });
});
