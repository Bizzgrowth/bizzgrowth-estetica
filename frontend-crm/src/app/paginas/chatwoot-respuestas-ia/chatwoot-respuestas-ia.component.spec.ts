import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import type { MarcaRespuestaIaVista, RespuestaIaVista } from '@bizzgrowth-crm/contratos';
import { AtencionPagina } from '../../core/shared/datos/atencion-pagina.service';
import { INTERVALO_MS } from '../../core/shared/datos/recurso';
import { ApiService, type ErrorApi } from '../../core/shared/services/api.service';
import { SesionPerdida, SesionService } from '../../core/shared/services/sesion.service';
import { PEDIR_CONTEXTO, SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { elegirOpcion, valorDelSelector } from '../../core/shared/components/selector/selector.testing';
import { ChatwootRespuestasIaComponent } from './chatwoot-respuestas-ia.component';
import {
  ChatwootRespuestasIaService,
  ENTORNO_CHATWOOT_RESPUESTAS_IA,
  type EntornoChatwootRespuestasIa,
} from './chatwoot-respuestas-ia.service';
import { RUTA_RESPUESTAS_IA_PANEL, errorMarca, type RespuestasIaChatwoot } from './respuestas-ia-chatwoot';

/**
 * Dashboard App «Respuestas de la IA» (`/chatwoot-respuestas-ia`,;
 * dentro de Chatwoot).
 *
 * Lo que se fija: del `postMessage` solo cuenta lo que llega con el origen
 * exacto de la bandeja y desde la ventana padre; la página enseña SOLO las
 * respuestas de la conversación abierta (y nada de la anterior al cambiar de
 * conversación, aunque su respuesta llegue tarde); marcar manda la
 * conversación abierta, la categoría y qué debía decir, nada más; sin
 * `puedeMarcar` no hay botón; sin sesión, la pantalla de «inicia sesión» del
 * pipeline; con 403, el aviso de permiso; y se refresca sola cada 60 s, salvo
 * con el formulario de marca abierto. Datos inventados.
 */

const CHATWOOT = 'https://chat.ejemplo.test';

function respuesta(conversacion: number, mensajeId: number, minuto: number, extra: Partial<RespuestaIaVista> = {}): RespuestaIaVista {
  return {
    conversacion,
    bandejaId: 4,
    bandeja: 'WhatsApp [EJEMPLO]',
    mensajeId,
    respondidaEn: `2026-10-22T15:${String(minuto).padStart(2, '0')}:00.000Z`,
    pregunta: `Pregunta ${mensajeId} [EJEMPLO]`,
    respuesta: `Respuesta ${mensajeId} [EJEMPLO]`,
    adjuntos: 0,
    notas: [],
    conPersona: false,
    marca: null,
    ...extra,
  };
}

const MARCA: MarcaRespuestaIaVista = {
  id: 'm-1',
  categoria: 'falta_informacion',
  comentario: 'Que el evento existe [EJEMPLO]',
  marcadaPor: 'Asesora [EJEMPLO]',
  marcadaEn: '2026-10-22T16:00:00.000Z',
  atendidaPor: null,
  atendidaEn: null,
};

function vistaDe(conversacion: number, items: RespuestaIaVista[], puedeMarcar = true): RespuestasIaChatwoot {
  return { conversacion, items, cuentaChatwoot: '1', puedeMarcar };
}

const VISTA_41 = vistaDe(41, [respuesta(41, 501, 0), respuesta(41, 502, 5)]);
const VISTA_42 = vistaDe(42, [respuesta(42, 601, 10)]);

const prohibido: ErrorApi = { codigo: 'prohibido', mensaje: 'No tienes permiso para esta acción.', detalles: [], solicitudId: null, estado: 403 };

describe('ChatwootRespuestasIaComponent', () => {
  let fixture: ComponentFixture<ChatwootRespuestasIaComponent>;
  /** Espías sueltos (no métodos: `unbound-method`). */
  let servicio: { vista: jasmine.Spy; marcar: jasmine.Spy };
  let padre: { postMessage: jasmine.Spy };

  /** El «padre» es esta misma ventana: así un `MessageEvent` real puede traerla como `source`. */
  async function montar(
    vistas: Record<number, () => Observable<RespuestasIaChatwoot>> = { 41: () => of(VISTA_41), 42: () => of(VISTA_42) },
    entorno: Partial<EntornoChatwootRespuestasIa> = {},
  ): Promise<void> {
    servicio = { vista: jasmine.createSpy('vista'), marcar: jasmine.createSpy('marcar') };
    servicio.vista.and.callFake((id: number) => (vistas[id] ?? (() => throwError(() => new Error('sin vista'))))());
    servicio.marcar.and.returnValue(of(MARCA));
    padre = { postMessage: jasmine.createSpy('postMessage') };
    spyOn(window, 'postMessage').and.callFake(padre.postMessage);

    await TestBed.configureTestingModule({
      imports: [ChatwootRespuestasIaComponent],
      providers: [
        { provide: ChatwootRespuestasIaService, useValue: servicio },
        { provide: ENTORNO_CHATWOOT_RESPUESTAS_IA, useValue: { origen: CHATWOOT, padre: window, conversacionDirecta: null, ...entorno } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ChatwootRespuestasIaComponent);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  function contexto(id: unknown): string {
    return JSON.stringify({ event: 'appContext', data: { conversation: { id }, contact: { id: 99 }, currentAgent: { id: 1 } } });
  }

  function recibir(origin: string, data: string, source: MessageEventSource | null = window): void {
    window.dispatchEvent(new MessageEvent('message', { origin, data, source }));
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const mensajesVisibles = (): number[] =>
    Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="respuesta"]')).map(e => Number(e.dataset.mensaje));

  function abrirFormulario(mensajeId: number): HTMLFormElement {
    raiz().querySelector<HTMLElement>(`[data-mensaje="${mensajeId}"] [data-prueba="abrir-marca"]`)!.click();
    fixture.detectChanges();
    return raiz().querySelector<HTMLFormElement>(`[data-mensaje="${mensajeId}"] [data-prueba="formulario-marca"]`)!;
  }

  function enviar(formulario: HTMLFormElement, categoria: string, comentario: string): void {
    elegirOpcion(formulario, 'app-selector[name="categoria"]', categoria);
    fixture.detectChanges();
    formulario.querySelector<HTMLTextAreaElement>('textarea[name="comentario"]')!.value = comentario;
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  it('pide el contexto a Chatwoot con su origen exacto', async () => {
    await montar();
    expect(padre.postMessage).toHaveBeenCalledWith(PEDIR_CONTEXTO, CHATWOOT);
  });

  it('ignora el postMessage de otro origen o que no viene de la ventana padre', async () => {
    await montar();
    recibir('https://chat.otro.test', contexto(41));
    recibir(CHATWOOT, contexto(41), null);
    expect(servicio.vista).not.toHaveBeenCalled();
    expect(fixture.componentInstance.estado()).toBe('esperando');
  });

  it('con el contexto de Chatwoot pinta las respuestas de esa conversación, la más reciente primero, con su pregunta', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41));
    expect(servicio.vista).toHaveBeenCalledOnceWith(41);
    expect(raiz().querySelector('[data-prueba="titulo"]')?.textContent).toContain('Conversación 41');
    expect(mensajesVisibles()).toEqual([502, 501]);
    const primera = raiz().querySelector('[data-mensaje="502"]')!;
    expect(primera.querySelector('[data-prueba="pregunta"]')?.textContent).toContain('Pregunta 502');
    expect(primera.querySelector('[data-prueba="texto-respuesta"]')?.textContent).toContain('Respuesta 502');
    expect(raiz().querySelector<HTMLAnchorElement>('[data-prueba="panel"]')?.getAttribute('href')).toBe(RUTA_RESPUESTAS_IA_PANEL);
  });

  it('nunca enseña respuestas de otra conversación, aunque vinieran en la lista', async () => {
    await montar({ 41: () => of(vistaDe(41, [respuesta(41, 501, 0), respuesta(42, 601, 10), respuesta(7, 701, 20)])) });
    recibir(CHATWOOT, contexto(41));
    expect(mensajesVisibles()).toEqual([501]);
    expect(raiz().textContent).not.toContain('Respuesta 601');
  });

  it('si la vista que llega es de otra conversación, no la pinta', async () => {
    await montar({ 41: () => of(VISTA_42) });
    recibir(CHATWOOT, contexto(41));
    expect(mensajesVisibles()).toEqual([]);
    expect(fixture.componentInstance.estado()).toBe('error');
    expect(raiz().querySelector('[data-prueba="mensaje-error"]')?.textContent).toContain('no es de esta conversación');
  });

  it('al cambiar de conversación en Chatwoot no queda nada de la anterior, aunque su respuesta llegue tarde', async () => {
    const tarde41 = new Subject<RespuestasIaChatwoot>();
    const de42 = new Subject<RespuestasIaChatwoot>();
    await montar({ 41: () => tarde41, 42: () => de42 });
    recibir(CHATWOOT, contexto(41));
    recibir(CHATWOOT, contexto(42));
    expect(servicio.vista.calls.allArgs()).toEqual([[41], [42]]);
    expect(raiz().querySelector('[data-prueba="cargando"]')).not.toBeNull();
    tarde41.next(VISTA_41);
    fixture.detectChanges();
    expect(mensajesVisibles()).toEqual([]);
    de42.next(VISTA_42);
    fixture.detectChanges();
    expect(mensajesVisibles()).toEqual([601]);
    expect(raiz().querySelector('[data-prueba="titulo"]')?.textContent).toContain('Conversación 42');
  });

  it('marcar manda la conversación abierta, la categoría y qué debía decir (nada más) y pinta la marca', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41));
    enviar(abrirFormulario(501), 'falta_informacion', '  Que el evento existe [EJEMPLO]  ');
    expect(servicio.marcar).toHaveBeenCalledOnceWith(501, { conversacion: 41, categoria: 'falta_informacion', comentario: 'Que el evento existe [EJEMPLO]' });
    const cuerpo = servicio.marcar.calls.mostRecent().args[1] as Record<string, unknown>;
    expect(Object.keys(cuerpo).sort()).toEqual(['categoria', 'comentario', 'conversacion']);
    const marcada = raiz().querySelector('[data-mensaje="501"]')!;
    expect(marcada.querySelector('[data-prueba="marca"]')?.textContent).toContain('Para corregir');
    expect(marcada.querySelector('[data-prueba="comentario-marca"]')?.textContent).toContain('Que el evento existe');
    expect(marcada.querySelector('[data-prueba="formulario-marca"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="aviso"]')?.textContent).toContain('cola de correcciones');
    expect(raiz().querySelector('[data-mensaje="502"] [data-prueba="marca"]')).toBeNull();
  });

  it('sin categoría o con un comentario corto no llama a nadie y lo dice', async () => {
    await montar();
    recibir(CHATWOOT, contexto(41));
    const formulario = abrirFormulario(501);
    enviar(formulario, '', 'Algo que decir');
    enviar(formulario, 'tono', ' a ');
    expect(servicio.marcar).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-prueba="error-marca"]')?.textContent).toContain('qué debía decir');
  });

  it('sin `puedeMarcar` no hay botón ni formulario para marcar', async () => {
    await montar({ 41: () => of({ ...VISTA_41, puedeMarcar: false }) });
    recibir(CHATWOOT, contexto(41));
    expect(mensajesVisibles()).toEqual([502, 501]);
    expect(raiz().querySelector('[data-prueba="abrir-marca"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="formulario-marca"]')).toBeNull();
  });

  it('una respuesta ya marcada enseña su marca y deja cambiarla con lo que tenía', async () => {
    await montar({ 41: () => of(vistaDe(41, [respuesta(41, 501, 0, { marca: { ...MARCA, categoria: 'tono' } })])) });
    recibir(CHATWOOT, contexto(41));
    const formulario = abrirFormulario(501);
    expect(valorDelSelector(formulario, 'app-selector[name="categoria"]')).toBe('tono');
    expect(formulario.querySelector<HTMLTextAreaElement>('textarea[name="comentario"]')!.value).toBe(MARCA.comentario);
    expect(formulario.querySelector('[data-prueba="guardar-marca"]')?.textContent).toContain('Sustituir la marca');
  });

  it('un 403 al marcar se dice en el formulario y no pinta ninguna marca', async () => {
    await montar();
    servicio.marcar.and.returnValue(throwError(() => prohibido));
    recibir(CHATWOOT, contexto(41));
    enviar(abrirFormulario(501), 'tono', 'Más cercano [EJEMPLO]');
    expect(raiz().querySelector('[data-prueba="error-marca"]')?.textContent).toContain('no tiene permiso para marcar');
    expect(raiz().querySelector('[data-prueba="marca"]')).toBeNull();
  });

  it('sin sesión: la pantalla de «inicia sesión», que abre el CRM en otra pestaña y recarga al entrar', async () => {
    let conSesion = false;
    await montar({ 41: () => (conSesion ? of(VISTA_41) : throwError(() => new SinSesion())) });
    const abrir = spyOn(window, 'open');
    recibir(CHATWOOT, contexto(41));
    expect(fixture.componentInstance.estado()).toBe('sin_sesion');
    expect(raiz().querySelector('[data-prueba="sin-sesion"] h1')?.textContent).toContain('Inicia sesión en el CRM');
    expect(mensajesVisibles()).toEqual([]);
    raiz().querySelector<HTMLButtonElement>('[data-prueba="entrar"]')!.click();
    expect(abrir).toHaveBeenCalledOnceWith('/entrar', '_blank', 'noopener');
    conSesion = true;
    window.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', newValue: 'nuevo' }));
    fixture.detectChanges();
    expect(mensajesVisibles()).toEqual([502, 501]);
  });

  it('un 401 también es «inicia sesión»', async () => {
    await montar({ 41: () => throwError(() => ({ ...prohibido, codigo: 'no_autenticado', estado: 401 })) });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="sin-sesion"]')).not.toBeNull();
  });

  it('un 403 dice que el usuario no tiene permiso, sin respuestas a la vista', async () => {
    await montar({ 41: () => throwError(() => prohibido) });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="mensaje-error"]')?.textContent).toContain('no tiene permiso para ver las respuestas de la IA');
    expect(mensajesVisibles()).toEqual([]);
  });

  it('un 404 (conversación que el CRM no reconoce) enseña el mensaje del servidor', async () => {
    const noEncontrada: ErrorApi = { codigo: 'no_encontrado', mensaje: 'Esa conversación no existe en Chatwoot.', detalles: [], solicitudId: null, estado: 404 };
    await montar({ 41: () => throwError(() => noEncontrada) });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="mensaje-error"]')?.textContent).toContain('no existe en Chatwoot');
  });

  it('sin respuestas de la IA lo dice', async () => {
    await montar({ 41: () => of(vistaDe(41, [])) });
    recibir(CHATWOOT, contexto(41));
    expect(raiz().querySelector('[data-prueba="sin-respuestas"]')).not.toBeNull();
  });

  it('fuera de Chatwoot pide abrirla desde una conversación', async () => {
    await montar(undefined, { padre: null });
    expect(raiz().querySelector('[data-prueba="fuera"]')).not.toBeNull();
    expect(servicio.vista).not.toHaveBeenCalled();
  });

  it('fuera de un iframe, con ?conversacion=, carga esa conversación', async () => {
    await montar(undefined, { padre: null, conversacionDirecta: 42 });
    expect(servicio.vista).toHaveBeenCalledOnceWith(42);
    expect(mensajesVisibles()).toEqual([601]);
  });
});

describe('ChatwootRespuestasIaComponent · se refresca sola', () => {
  /** La pestaña siempre visible y sin diálogos: el reloj lo maneja `tick`. */
  const atencion = { visible: () => true, dialogoAbierto: () => false, alVolver: new Subject<void>().asObservable() };
  let vista: jasmine.Spy;

  beforeEach(async () => {
    vista = jasmine.createSpy('vista').and.returnValue(of(VISTA_41));
    await TestBed.configureTestingModule({
      imports: [ChatwootRespuestasIaComponent],
      providers: [
        { provide: ChatwootRespuestasIaService, useValue: { vista, marcar: jasmine.createSpy('marcar') } },
        // Fuera de un iframe, con ?conversacion=41: carga sin esperar a Chatwoot.
        { provide: ENTORNO_CHATWOOT_RESPUESTAS_IA, useValue: { origen: CHATWOOT, padre: null, conversacionDirecta: 41 } },
        { provide: AtencionPagina, useValue: atencion },
      ],
    }).compileComponents();
  });

  it('cada 60 s vuelve a pedir la conversación; si falla, deja las respuestas y dice de cuándo son', fakeAsync(() => {
    const f = TestBed.createComponent(ChatwootRespuestasIaComponent);
    f.detectChanges();
    const raiz = f.nativeElement as HTMLElement;
    expect(vista).toHaveBeenCalledTimes(1);

    vista.and.returnValue(of(vistaDe(41, [respuesta(41, 503, 20), ...VISTA_41.items])));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(vista).toHaveBeenCalledTimes(2);
    // El refresco va «en fondo»: sin el velo global de carga.
    expect(vista.calls.mostRecent().args).toEqual([41, true]);
    expect(raiz.querySelectorAll('[data-prueba="respuesta"]').length).toBe(3);

    vista.and.returnValue(throwError(() => ({ ...prohibido, codigo: 'error_interno', estado: 502, mensaje: 'Caído [EJEMPLO]' })));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(raiz.querySelectorAll('[data-prueba="respuesta"]').length).toBe(3);
    expect(raiz.querySelector('[data-prueba="error"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="sin-actualizar"]')?.textContent).toContain('No pudimos actualizar');
    f.destroy();
  }));

  it('con el formulario de marca abierto no refresca: no se mueve lo que se escribe', fakeAsync(() => {
    const f = TestBed.createComponent(ChatwootRespuestasIaComponent);
    f.detectChanges();
    const raiz = f.nativeElement as HTMLElement;
    raiz.querySelector<HTMLElement>('[data-mensaje="501"] [data-prueba="abrir-marca"]')!.click();
    f.detectChanges();
    tick(INTERVALO_MS * 3);
    expect(vista).toHaveBeenCalledTimes(1);
    // Al cerrarlo, en el siguiente turno vuelve a refrescar.
    raiz.querySelector<HTMLElement>('[data-mensaje="501"] [data-prueba="abrir-marca"]')!.click();
    f.detectChanges();
    tick(INTERVALO_MS);
    expect(vista).toHaveBeenCalledTimes(2);
    f.destroy();
  }));
});

describe('errorMarca', () => {
  it('pide una categoría de la lista y qué debía decir entre 3 y 1000 caracteres', () => {
    expect(errorMarca('', 'Algo que decir')).toContain('Elige');
    expect(errorMarca('inventada', 'Algo que decir')).toContain('Elige');
    expect(errorMarca('tono', '  ab  ')).toContain('entre 3 y 1000');
    expect(errorMarca('tono', 'x'.repeat(1001))).toContain('entre 3 y 1000');
    expect(errorMarca('otro', 'abc')).toBeNull();
  });
});

describe('ChatwootRespuestasIaService', () => {
  const unaHora = Math.floor(Date.now() / 1000) + 3600;
  const token = `x.${btoa(JSON.stringify({ exp: unaHora })).replace(/=+$/, '')}.y`;

  function montarServicio(sesion: Partial<Record<'token' | 'refresco', () => string | null>> & { renovar?: () => Observable<string>; limpiar?: () => void }) {
    const api = { get: jasmine.createSpy('get').and.returnValue(of(VISTA_41)), put: jasmine.createSpy('put').and.returnValue(of(MARCA)) };
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: api },
        { provide: SesionService, useValue: { token: () => null, refresco: () => null, ...sesion } },
      ],
    });
    return { api, servicio: TestBed.inject(ChatwootRespuestasIaService) };
  }

  it('la vista va a respuestas-ia/chatwoot con el número de la conversación', () => {
    const { api, servicio } = montarServicio({ token: () => token });
    let vista: RespuestasIaChatwoot | undefined;
    servicio.vista(41).subscribe(v => (vista = v));
    expect(api.get).toHaveBeenCalledOnceWith('respuestas-ia/chatwoot', { conversacion: 41 });
    expect(vista?.conversacion).toBe(41);
  });

  it('marcar es PUT a respuestas-ia/chatwoot/<mensaje>/marca con conversación, categoría y comentario; nada más', () => {
    const { api, servicio } = montarServicio({ token: () => token });
    const entrada = { conversacion: 41, categoria: 'tono' as const, comentario: 'Más cercano', persona: 'p-1', cuenta: 'otra' };
    servicio.marcar(501, entrada).subscribe();
    expect(api.put).toHaveBeenCalledOnceWith('respuestas-ia/chatwoot/501/marca', { conversacion: 41, categoria: 'tono', comentario: 'Más cercano' });
  });

  it('sin sesión no llama al backend: SinSesion', () => {
    const { api, servicio } = montarServicio({});
    let fallo: unknown;
    servicio.vista(41).subscribe({ error: (e: unknown) => (fallo = e) });
    servicio.marcar(501, { conversacion: 41, categoria: 'tono', comentario: 'Más cercano' }).subscribe({ error: (e: unknown) => (fallo = e) });
    expect(api.get).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
    expect(fallo).toEqual(jasmine.any(SinSesion));
  });

  it('con el token vencido y la API rechaza la renovación: SinSesion, sin llamar al backend', () => {
    const vencido = `x.${btoa(JSON.stringify({ exp: 1 })).replace(/=+$/, '')}.y`;
    const { api, servicio } = montarServicio({ token: () => vencido, refresco: () => 'r', renovar: () => throwError(() => new SesionPerdida()) });
    let fallo: unknown;
    servicio.vista(41).subscribe({ error: (e: unknown) => (fallo = e) });
    expect(api.get).not.toHaveBeenCalled();
    expect(fallo).toEqual(jasmine.any(SinSesion));
  });

  it('con el token vencido y el servidor sin responder: el fallo pasa tal cual y la sesión no se borra', () => {
    const vencido = `x.${btoa(JSON.stringify({ exp: 1 })).replace(/=+$/, '')}.y`;
    const limpiar = jasmine.createSpy('limpiar');
    const caido = new HttpErrorResponse({ status: 502 });
    const { api, servicio } = montarServicio({ token: () => vencido, refresco: () => 'r', renovar: () => throwError(() => caido), limpiar });
    let fallo: unknown;
    servicio.vista(41).subscribe({ error: (e: unknown) => (fallo = e) });
    expect(api.get).not.toHaveBeenCalled();
    expect(fallo).toBe(caido);
    expect(limpiar).not.toHaveBeenCalled();
  });
});
