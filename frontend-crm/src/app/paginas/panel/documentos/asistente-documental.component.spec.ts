import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, type Route } from '@angular/router';
import type { CategoriaDocumentalVista, CodigoPermiso, RespuestaAsistenteDocumental } from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { AsistenteDocumentalComponent } from './asistente-documental.component';

/**
 * «Preguntar a la IA» en Documentos: apagado lo dice (y a quien administra la IA le deja el enlace para encenderlo);
 * encendido se pregunta con solo escribir (Enter o el botón), los filtros van plegados y son opcionales, y pinta la
 * respuesta con sus fuentes enlazadas a la ficha de cada documento, las referencias negocios aparte, el saludo con
 * preguntas que se pulsan y, si no encontró nada, los documentos parecidos. La API es falsa (`HttpTestingController`):
 * nada sale a la red. Datos [EJEMPLO].
 */

const CATEGORIAS: CategoriaDocumentalVista[] = [
  { codigo: 'permiso', nombre: 'Permiso', negocio: false, sensible: false, exigeVencimiento: true, criticidadDefecto: 'critico' },
  { codigo: 'historia_negocio', nombre: 'Ficha del cliente (referencia)', negocio: true, sensible: true, exigeVencimiento: false, criticidadDefecto: null },
];

const RESPUESTA: RespuestaAsistenteDocumental = {
  pregunta: '¿Cuál es la vigencia del permiso?',
  tipo: 'respuesta',
  encontrado: true,
  sugerencias: [],
  parecidos: [],
  respuesta: 'El permiso vence el 1 de marzo de 2027 [1].',
  citas: [{ id: 'doc-1', titulo: 'Permiso [EJEMPLO]', categoriaNombre: 'Permiso', estado: 'vigente', fechaVencimiento: '2027-03-01' }],
  revisados: 3,
  coinciden: 12,
  referencias: [{ id: 'doc-9', titulo: 'Ficha del cliente [EJEMPLO]', categoriaNombre: 'Ficha del cliente (referencia)', estado: 'vigente', fechaVencimiento: null }],
  filtros: { categoria: null, vencimiento: null, desde: null, hasta: null },
  hoy: '2026-11-27',
};

describe('AsistenteDocumentalComponent («Preguntar a la IA»)', () => {
  let fixture: ComponentFixture<AsistenteDocumentalComponent>;
  let http: HttpTestingController;

  async function montar(encendido: boolean, permisos: CodigoPermiso[] = ['documento:leer'], sugerencias: string[] = []): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [AsistenteDocumentalComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: SesionService,
          useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), usuario: signal({ id: 'u-1', permisos }), cuentaActiva: signal(null), cuentaId: () => null },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AsistenteDocumentalComponent);
    fixture.componentInstance.categorias = CATEGORIAS;
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/documentos/asistente') && r.method === 'GET').flush({ encendido, sugerencias });
    fixture.detectChanges();
  }

  // La prueba de la ruta no monta el componente: sin `http`, no hay nada que verificar.
  afterEach(() => http?.verify());

  const raiz = () => fixture.nativeElement as HTMLElement;

  function escribir(texto: string): void {
    const caja = raiz().querySelector<HTMLTextAreaElement>('[data-pregunta-ia]')!;
    caja.value = texto;
    caja.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('apagado: lo dice, sin formulario; a quien administra la IA le deja el enlace para encenderlo', async () => {
    await montar(false, ['documento:leer', 'ia:gestionar']);
    expect(raiz().querySelector('[data-asistente-apagado]')?.textContent).toContain('está apagado');
    expect(raiz().querySelector('[data-pregunta-ia]')).toBeNull();
    expect(raiz().querySelector('[data-enlace-encender]')?.getAttribute('href')).toBe('/panel/ia/asistente-de-documentos');
  });

  it('apagado y sin permiso de la IA: sin enlace', async () => {
    await montar(false);
    expect(raiz().querySelector('[data-enlace-encender]')).toBeNull();
    expect(raiz().textContent).toContain('Lo enciende quien administra');
  });

  const post = () => http.expectOne(r => r.url.endsWith('/documentos/asistente') && r.method === 'POST');

  it('encendido: se pregunta con solo escribir y Enter; los filtros están plegados y van en null', async () => {
    await montar(true);
    const afinar = raiz().querySelector<HTMLDetailsElement>('[data-afinar]')!;
    expect(afinar.open).toBeFalse();
    expect(afinar.querySelector('summary')?.textContent).toContain('Afinar la búsqueda (opcional)');
    escribir('hola');
    raiz().querySelector<HTMLTextAreaElement>('[data-pregunta-ia]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(post().request.body).toEqual({ pregunta: 'hola', categoria: null, vencimiento: null });
    // La caja queda vacía para la siguiente pregunta, y la pregunta se ve en la conversación.
    expect(raiz().querySelector<HTMLTextAreaElement>('[data-pregunta-ia]')!.value).toBe('');
    expect(raiz().querySelector('[data-turno]')?.textContent).toContain('hola');
  });

  it('afinando: manda la pregunta con la categoría y el vencimiento elegidos, y se pueden quitar', async () => {
    await montar(true);
    const boton = raiz().querySelector<HTMLButtonElement>('[data-preguntar]')!;
    expect(boton.disabled).toBeTrue();
    escribir('¿Qué vence?');
    elegirOpcion(raiz(), '[data-pregunta-categoria]', 'permiso');
    elegirOpcion(raiz(), '[data-pregunta-vencimiento]', 'este_mes');
    fixture.detectChanges();
    expect(raiz().querySelector('[data-filtros-puestos]')?.textContent).toContain('2 filtros puestos');
    boton.click();
    const peticion = post();
    expect(peticion.request.body).toEqual({ pregunta: '¿Qué vence?', categoria: 'permiso', vencimiento: 'este_mes' });
    peticion.flush({ ...RESPUESTA, tipo: 'sin_resultados', citas: [], referencias: [], encontrado: false, revisados: 0, respuesta: 'Ningún documento de los que puedes ver vence este mes.' });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-respuesta-texto]')?.textContent).toContain('Ningún documento');
    expect(raiz().querySelector('[data-fuentes]')).toBeNull();
    raiz().querySelector<HTMLButtonElement>('[data-quitar-filtros]')!.click();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-filtros-puestos]')).toBeNull();
  });

  it('los ejemplos del inicio salen del servidor y un clic pregunta de una vez', async () => {
    await montar(true, ['documento:leer'], ['¿Cuándo vence la póliza de responsabilidad civil?', '¿Qué documentos vencen este mes?']);
    const ejemplos = raiz().querySelectorAll<HTMLButtonElement>('[data-ejemplo]');
    expect(ejemplos.length).toBe(2);
    ejemplos[0]!.click();
    fixture.detectChanges();
    const peticion = post();
    expect(peticion.request.body).toEqual({ pregunta: '¿Cuándo vence la póliza de responsabilidad civil?', categoria: null, vencimiento: null });
    peticion.flush(RESPUESTA);
    fixture.detectChanges();
    expect(raiz().querySelector('[data-inicio]')).toBeNull();
  });

  it('«hola»: el saludo trae preguntas que se pulsan, sin pie de la IA', async () => {
    await montar(true);
    escribir('hola');
    raiz().querySelector<HTMLButtonElement>('[data-preguntar]')!.click();
    post().flush({
      ...RESPUESTA,
      pregunta: 'hola',
      tipo: 'saludo',
      encontrado: false,
      respuesta: '¡Hola! Aquí puedes preguntar por los documentos del negocio.',
      sugerencias: ['¿Cuándo vence la póliza de responsabilidad civil?', '¿Qué documentos vencen este mes?', '¿Qué dice el protocolo de bioseguridad?'],
      citas: [],
      referencias: [],
      revisados: 0,
      coinciden: 0,
    });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-respuesta-texto]')?.textContent).toContain('¡Hola!');
    expect(raiz().querySelector('[data-respuesta-pie]')).toBeNull();
    const sugerencias = raiz().querySelectorAll<HTMLButtonElement>('[data-sugerencia]');
    expect(sugerencias.length).toBe(3);
    sugerencias[1]!.click();
    fixture.detectChanges();
    expect(post().request.body).toEqual({ pregunta: '¿Qué documentos vencen este mes?', categoria: null, vencimiento: null });
    // La nueva pregunta queda arriba y la anterior sigue a la vista.
    const turnos = raiz().querySelectorAll('[data-turno]');
    expect(turnos.length).toBe(2);
    expect(turnos[0]!.textContent).toContain('¿Qué documentos vencen este mes?');
  });

  it('sin resultados: lo dice y enlaza los documentos de nombre parecido', async () => {
    await montar(true);
    escribir('¿Y la polisa sivil?');
    raiz().querySelector<HTMLButtonElement>('[data-preguntar]')!.click();
    post().flush({
      ...RESPUESTA,
      pregunta: '¿Y la polisa sivil?',
      tipo: 'sin_resultados',
      encontrado: false,
      respuesta: 'No encontramos nada sobre eso en los documentos que puedes ver. Estos son los de nombre más parecido:',
      citas: [],
      referencias: [],
      revisados: 0,
      coinciden: 0,
      parecidos: [{ id: 'doc-5', titulo: 'Póliza de responsabilidad civil [EJEMPLO]', categoriaNombre: 'Otro', estado: 'por_vencer', fechaVencimiento: '2026-12-01' }],
    });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-respuesta-texto]')?.textContent).toContain('No encontramos nada sobre eso');
    const parecido = raiz().querySelector('[data-parecido="doc-5"]')!;
    expect(parecido.querySelector('a')?.getAttribute('href')).toBe('/panel/documentos/doc-5');
    expect(raiz().querySelector('[data-respuesta-pie]')).toBeNull();
  });

  it('la respuesta lleva sus fuentes enlazadas a la ficha, las referencias negocios aparte y cuántos leyó', async () => {
    await montar(true);
    escribir(RESPUESTA.pregunta);
    raiz().querySelector<HTMLButtonElement>('[data-preguntar]')!.click();
    post().flush(RESPUESTA);
    fixture.detectChanges();
    expect(raiz().querySelector('[data-respuesta-texto]')?.textContent).toContain('[1]');
    const fuente = raiz().querySelector('[data-fuente="doc-1"]')!;
    expect(fuente.textContent).toContain('Permiso [EJEMPLO]');
    expect(fuente.querySelector('a')?.getAttribute('href')).toBe('/panel/documentos/doc-1');
    expect(raiz().querySelector('[data-referencias]')?.textContent).toContain('Ficha del cliente [EJEMPLO]');
    const pie = raiz().querySelector('[data-respuesta-pie]')?.textContent ?? '';
    expect(pie).toContain('La IA leyó 3 documentos');
    expect(pie).toContain('de 12 que coinciden');
  });

  it('un error de la API se enseña con su mensaje', async () => {
    await montar(true);
    escribir('¿Cuál es la vigencia del permiso?');
    raiz().querySelector<HTMLButtonElement>('[data-preguntar]')!.click();
    http
      .expectOne(r => r.method === 'POST')
      .flush({ codigo: 'demasiadas_peticiones', mensaje: 'Se alcanzó el tope diario del asistente de documentos.', detalles: [], solicitudId: null }, { status: 429, statusText: 'Too Many' });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-fallo-pregunta]')?.textContent).toContain('tope diario');
  });

  it('la ficha de un documento tiene su ruta con el mismo permiso, después de «configuracion»', () => {
    const panel = (routes as Route[]).find(r => r.children?.some(c => c.path === 'documentos'))!;
    const rutas = panel.children!.map(c => c.path);
    expect(rutas.indexOf('documentos/:id')).toBeGreaterThan(rutas.indexOf('documentos/configuracion'));
    expect(panel.children!.find(c => c.path === 'documentos/:id')?.canActivate?.length).toBe(1);
  });
});
