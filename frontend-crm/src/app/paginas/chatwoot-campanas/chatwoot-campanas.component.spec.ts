import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { Observable, of, throwError } from 'rxjs';
import type {
  CampanaVista,
  ListaPlantillasWhatsapp,
  OpcionesSegmentacion,
  PlantillaWhatsappVista,
  SegmentoCampanaVista,
  UsuarioVista,
  VistaPreviaSegmento,
} from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../core/shared/services/api.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionPerdida, SesionService } from '../../core/shared/services/sesion.service';
import { SupervisionService } from '../../core/shared/services/supervision.service';
import { SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { EnvioCampanasService, type EstadoEnvioCampanas } from '../panel/campanas/envio-campanas.service';
import { PlantillasWhatsappService } from '../panel/campanas/plantillas-whatsapp.service';
import { SegmentacionCampanasService } from '../panel/campanas/segmentacion-campanas.service';
import { estadoDeUsuario, resumenSegmento } from './campanas-chatwoot';
import { ChatwootCampanasComponent } from './chatwoot-campanas.component';
import { ChatwootCampanasService } from './chatwoot-campanas.service';

/**
 * «Campañas» dentro de Chatwoot (F-CW-CAMP): la Dashboard App
 * `/chatwoot-campanas`.
 *
 * Lo que se fija: sin sesión, la pantalla «inicia sesión» que abre el login en
 * otra pestaña y se recarga sola; sin `campana:leer` o sin cuenta elegida, el
 * aviso y nada más (ni una petición de campañas); con sesión, las tres
 * pestañas con las pantallas del panel (sin su propia barra de pestañas), el
 * envío apagado a la vista, las plantillas con su categoría y lo que falta de
 * Meta, y los segmentos con su resumen y su alcance. La sesión sigue:
 * se renueva antes de pedir si está por vencer, y si no se puede, es «sin
 * sesión». Datos inventados.
 */

const USUARIO = (permisos: string[], cuentaId: string | null = 'cuenta-1'): UsuarioVista =>
  ({
    id: 'u-1',
    nombreCompleto: 'Asesora [EJEMPLO]',
    email: 'asesora@ejemplo.invalid',
    rol: cuentaId ? 'user' : 'owner',
    cuentaId,
    estado: 'activo',
    permisos,
  }) as UsuarioVista;

const CAMPANA: CampanaVista = {
  id: 'c-1',
  nombre: 'Reagendar [EJEMPLO]',
  segmento: 'no_asistio',
  mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?',
  estado: 'en_revision',
  creadaPor: 'Autora',
  creadaEn: '2026-10-20T15:00:00.000Z',
  aprobadaPor: null,
  aprobadaEn: null,
  motivoRechazo: null,
  destinatarios: 3,
  excluidosPorControl: 0,
  enviadaEn: null,
};

const ENVIO_APAGADO: EstadoEnvioCampanas = {
  estado: 'apagado',
  encendido: false,
  configurado: false,
  motivo: 'El envío está apagado (CRM_ENVIO_CAMPANAS): nadie ha recibido nada.',
  variable: 'CRM_ENVIO_CAMPANAS',
  bandeja: null,
  topeDiario: 50,
  lote: 10,
  porMinuto: 20,
  ventana: 'lunes a viernes de 7:00 a 19:00',
  avisos: [],
  proveedor: 'chatwoot',
  fueraDeVentana: null,
};

const PLANTILLA: PlantillaWhatsappVista = {
  id: 'p-1',
  nombre: 'reagendar_asesoria',
  categoria: 'utility',
  categoriaMeta: null,
  idioma: 'es',
  cuerpo: 'Hola {{1}}, ¿reagendamos tu asesoría?',
  ejemplos: ['Nombre'],
  descripcion: null,
  estado: 'aprobada',
  estadoMeta: 'APPROVED',
  motivoMeta: null,
  metaId: '990000000000001',
  enviadaEn: '2026-10-21T15:00:00.000Z',
  sincronizadaEn: '2026-10-21T15:00:00.000Z',
  creadaPor: 'Autora',
  creadaEn: '2026-10-20T15:00:00.000Z',
  esEjemplo: false,
};

const SIN_META = 'Falta configurar Meta en el CRM (META_WABA_ID, META_TOKEN_PLANTILLAS, META_GRAPH_VERSION): no se puede enviar ni sincronizar.';
const PLANTILLAS: ListaPlantillasWhatsapp = {
  items: [PLANTILLA, { ...PLANTILLA, id: 'p-2', nombre: 'promo_mes', categoria: 'marketing', estado: 'borrador', estadoMeta: null, metaId: null }],
  meta: { encendido: true, configurado: false, motivo: SIN_META, variable: 'MEJORAS_PLANTILLAS_META' },
};

const OPCIONES: OpcionesSegmentacion = {
  temperaturas: ['frio', 'tibio', 'caliente'],
  origenes: ['meta_ads'],
  servicios: [{ id: 'pr-1', nombre: 'Asesoría inicial [EJEMPLO]', categoria: 'premium' }],
  categorias: ['premium'],
  pipelines: [
    {
      id: 'pi-1',
      nombre: 'Contact center [EJEMPLO]',
      tipoPersona: 'lead',
      activo: true,
      etapas: [
        { id: 'e-1', nombre: 'Nuevo', provisional: false },
        { id: 'e-2', nombre: 'Interesado', provisional: true },
      ],
    },
  ],
  etiquetas: [],
  etiquetasDisponibles: false,
};

const SEGMENTOS: SegmentoCampanaVista[] = [
  {
    id: 's-1',
    nombre: 'Calientes de anuncios [EJEMPLO]',
    descripcion: null,
    definicion: { modo: 'filtros', filtros: { temperaturas: ['caliente', 'tibio'], origenes: ['meta_ads'], creadoDesde: '2026-10-01' } },
    creadoPor: 'Autora',
    creadoEn: '2026-10-20T15:00:00.000Z',
    campanas: 2,
    esEjemplo: true,
  },
  {
    id: 's-2',
    nombre: 'Interesados',
    descripcion: 'Del pipeline',
    definicion: { modo: 'pipeline', pipeline: { pipelineId: 'pi-1', etapaIds: ['e-2'] } },
    creadoPor: null,
    creadoEn: '2026-10-21T15:00:00.000Z',
    campanas: 1,
    esEjemplo: false,
  },
];

const ALCANCE: VistaPreviaSegmento = {
  total: 7,
  destinatarios: 5,
  excluidos: 2,
  porMotivo: [{ clave: 'sinConsentimiento', motivo: 'Sin consentimiento de datos.', total: 2 }],
  muestra: [],
  avisos: [],
};

const prohibido: ErrorApi = { codigo: 'prohibido', mensaje: 'No tienes permiso.', detalles: [], solicitudId: null, estado: 403 };

describe('ChatwootCampanasComponent (R3 F-CW-CAMP)', () => {
  let fixture: ComponentFixture<ChatwootCampanasComponent>;
  let campanas: jasmine.Spy;
  let listarPlantillas: jasmine.Spy;
  let alcance: jasmine.Spy;
  let usuario: jasmine.Spy;

  async function montar(o: { usuario: () => Observable<UsuarioVista>; permisos?: string[]; cuentaLocal?: string | null }): Promise<void> {
    // quien administra las campañas (Gestión y Supervisión) ve y crea; `campana:leer` solo, solo ve.
    const permisos = o.permisos ?? ['campana:leer', 'campana:administrar'];
    usuario = jasmine.createSpy('usuario').and.callFake(o.usuario);
    campanas = jasmine.createSpy('campanas').and.returnValue(of({ items: [CAMPANA] }));
    listarPlantillas = jasmine.createSpy('listar').and.returnValue(of(PLANTILLAS));
    alcance = jasmine.createSpy('alcance').and.returnValue(of(ALCANCE));
    await TestBed.configureTestingModule({
      imports: [ChatwootCampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        {
          provide: ChatwootCampanasService,
          useValue: { usuario, segmentos: () => of({ items: SEGMENTOS }), opciones: () => of(OPCIONES), alcance },
        },
        {
          provide: SesionService,
          useValue: {
            puede: (p: string) => permisos.includes(p),
            usuario: () => USUARIO(permisos),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            cuentaActiva: () => null,
            cuentaId: () => (o.cuentaLocal === undefined ? 'cuenta-1' : o.cuentaLocal),
          },
        },
        { provide: SupervisionService, useValue: { campanas } },
        {
          provide: EnvioCampanasService,
          useValue: {
            estado: () => of(ENVIO_APAGADO),
            detalle: () => of(null),
            presupuesto: () => throwError(() => prohibido),
            bajas: () => throwError(() => prohibido),
          },
        },
        { provide: PlantillasWhatsappService, useValue: { listar: listarPlantillas } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ChatwootCampanasComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const uno = (prueba: string): HTMLElement | null => raiz().querySelector<HTMLElement>(`[data-prueba="${prueba}"]`);
  const todos = (prueba: string): HTMLElement[] => Array.from(raiz().querySelectorAll<HTMLElement>(`[data-prueba="${prueba}"]`));
  const pulsar = (prueba: string): void => {
    uno(prueba)!.click();
    fixture.detectChanges();
  };

  it('sin sesión: «inicia sesión» en otra pestaña, nada de campañas, y se recarga sola cuando vuelve la sesión', async () => {
    let conSesion = false;
    await montar({ usuario: () => (conSesion ? of(USUARIO(['campana:leer'])) : throwError(() => new SinSesion())) });
    expect(uno('sin-sesion')).not.toBeNull();
    expect(raiz().querySelector('app-campanas')).toBeNull();
    expect(campanas).not.toHaveBeenCalled();

    const abrir = spyOn(globalThis, 'open');
    pulsar('entrar');
    expect(abrir).toHaveBeenCalledOnceWith('/entrar', '_blank', 'noopener');

    conSesion = true;
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', newValue: 'token-nuevo' }));
    fixture.detectChanges();
    expect(uno('sin-sesion')).toBeNull();
    expect(raiz().querySelector('app-campanas')).not.toBeNull();
  });

  it('un 401 al cargar el usuario también es «sin sesión»; otro error dice cuál y deja reintentar', async () => {
    await montar({ usuario: () => throwError(() => ({ ...prohibido, codigo: 'no_autenticado', estado: 401 })) });
    expect(uno('sin-sesion')).not.toBeNull();
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar({ usuario: () => throwError(() => ({ ...prohibido, codigo: 'caido', mensaje: 'El CRM no responde.', estado: 503 })) });
    expect(uno('mensaje-error')?.textContent).toContain('El CRM no responde.');
  });

  it('sin campana:leer: dice que no tiene permiso y no pide ni campañas ni plantillas', async () => {
    await montar({ usuario: () => of(USUARIO(['conversacion:leer'])), permisos: ['conversacion:leer'] });
    expect(uno('sin-permiso')).not.toBeNull();
    expect(raiz().querySelector('app-campanas, app-plantillas-whatsapp, app-segmentos-guardados')).toBeNull();
    expect(campanas).not.toHaveBeenCalled();
    expect(listarPlantillas).not.toHaveBeenCalled();
  });

  it('de plataforma y sin cuenta elegida: pide elegirla en el CRM, y no pide campañas', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'], null)), cuentaLocal: null });
    expect(uno('sin-cuenta')).not.toBeNull();
    expect(campanas).not.toHaveBeenCalled();
  });

  it('con sesión: tres pestañas; «Campañas» es la del panel sin su propia barra, con el envío apagado a la vista', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])) });
    expect(todos('cc-pestana-campanas').length + todos('cc-pestana-segmentos').length + todos('cc-pestana-plantillas').length).toBe(3);
    expect(uno('cc-pestana-campanas')?.getAttribute('aria-selected')).toBe('true');
    expect(campanas).toHaveBeenCalled();
    const modulo = uno('modulo-campanas')!;
    expect(modulo.textContent).toContain('Reagendar [EJEMPLO]');
    expect(uno('envio-apagado')?.textContent).toContain('El envío de campañas está apagado');
    // La barra «Campañas | Plantillas de WhatsApp» del panel no se ve: aquí las pestañas son las de arriba.
    const barra = modulo.querySelector<HTMLElement>('.pestanas');
    expect(barra).not.toBeNull();
    expect(getComputedStyle(barra!).display).toBe('none');
    expect(uno('abrir-panel')?.getAttribute('href')).toBe('/panel/campanas');
    expect(uno('abrir-panel')?.getAttribute('target')).toBe('_blank');
  });

  it('«Plantillas»: cada una con su categoría y su estado en Meta; sin las variables de Meta lo dice y no rompe', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])), permisos: ['campana:leer', 'campana:administrar'] });
    pulsar('cc-pestana-plantillas');
    expect(uno('cc-pestana-plantillas')?.getAttribute('aria-selected')).toBe('true');
    expect(raiz().querySelector('app-campanas')).toBeNull();
    expect(todos('categoria').map(c => c.textContent?.trim())).toEqual(['Utilidad', 'Marketing']);
    const texto = raiz().querySelector('app-plantillas-whatsapp')?.textContent ?? '';
    expect(texto).toContain('Aprobada por Meta');
    expect(texto).toContain('Borrador');
    // Un motivo con nombres de ajustes del servidor no se enseña: qué pasa y qué hacer, en una línea.
    expect(uno('meta-apagado')?.textContent).toContain('El envío de plantillas a Meta está apagado');
    expect(uno('meta-apagado')?.textContent).toContain('está apagado en el servidor');
    expect(uno('meta-apagado')?.textContent).not.toMatch(/av[ií]sanos|escr[ií]benos/i);
    expect(uno('meta-apagado')?.textContent).not.toContain('META_TOKEN_PLANTILLAS');
    expect(uno('leyenda-plantillas')?.textContent).toContain('la única que se puede usar en una campaña');
    expect(uno('nueva-plantilla')).not.toBeNull();
    // Sin Meta configurada, ni «Sincronizar» ni «Enviar a Meta» se pueden pulsar.
    expect((uno('sincronizar') as HTMLButtonElement).disabled).toBeTrue();
    expect(todos('enviar-a-meta').every(b => (b as HTMLButtonElement).disabled)).toBeTrue();
  });

  it('«Segmentos»: el resumen de cada uno con nombres, cuántas campañas lo usan y su alcance de hoy', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])) });
    pulsar('cc-pestana-segmentos');
    // La lista sale de la caché común (`recurso()`): se pide al pintar la pestaña.
    await fixture.whenStable();
    fixture.detectChanges();
    const resumenes = todos('resumen').map(r => r.textContent?.trim());
    expect(resumenes).toEqual([
      'Por filtros: temperatura caliente y tibio · origen Anuncios de Meta · creado desde el 1/10/2026',
      'Por pipeline y etapa: «Contact center [EJEMPLO]», Interesado',
    ]);
    expect(todos('usos').map(u => u.textContent?.trim())).toEqual(['2 campañas', '1 campaña']);
    expect(uno('nuevo-segmento')).not.toBeNull();
    todos('ver-alcance')[0].click();
    fixture.detectChanges();
    expect(alcance).toHaveBeenCalledOnceWith('s-1');
    expect(uno('alcance')?.textContent).toContain('5');
    expect(uno('alcance')?.textContent).toContain('Sin consentimiento');
  });

  it('«Segmentos» con Campañas administrable: ve, crea y calcula', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])), permisos: ['campana:leer', 'campana:administrar'] });
    pulsar('cc-pestana-segmentos');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(todos('segmento').length).toBe(2);
    // Sin botón «Actualizar»: se refresca sola.
    expect(raiz().textContent).not.toContain('Actualizar');
    expect(uno('nuevo-segmento')).not.toBeNull();
  });

  it('solo con campana:leer (asesor comercial): ve segmentos y plantillas, sin crear ni mandar a Meta', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])), permisos: ['campana:leer'] });
    pulsar('cc-pestana-segmentos');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(todos('segmento').length).toBe(2);
    expect(uno('nuevo-segmento')).toBeNull();
    pulsar('cc-pestana-plantillas');
    fixture.detectChanges();
    expect(todos('categoria').length).toBeGreaterThan(0);
    expect(uno('nueva-plantilla')).toBeNull();
    expect(uno('sincronizar')).toBeNull();
    expect(todos('enviar-a-meta').length).toBe(0);
  });

  it('las flechas mueven entre pestañas, en círculo', async () => {
    await montar({ usuario: () => of(USUARIO(['campana:leer'])) });
    const lista = raiz().querySelector<HTMLElement>('[role="tablist"]')!;
    lista.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    expect(uno('cc-pestana-segmentos')?.getAttribute('aria-selected')).toBe('true');
    lista.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    lista.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    fixture.detectChanges();
    expect(uno('cc-pestana-plantillas')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe('Dashboard App «Campañas» · reglas de pantalla (R3 F-CW-CAMP)', () => {
  it('estadoDeUsuario: sin campana:leer no se enseña nada; de plataforma sin cuenta, que la elija', () => {
    expect(estadoDeUsuario({ permisos: ['campana:leer'], cuentaId: 'c' }, null)).toBe('lista');
    expect(estadoDeUsuario({ permisos: ['lead:leer'], cuentaId: 'c' }, 'c')).toBe('sin_permiso');
    expect(estadoDeUsuario({ permisos: ['campana:leer'], cuentaId: null }, null)).toBe('sin_cuenta');
    expect(estadoDeUsuario({ permisos: ['campana:leer'], cuentaId: null }, 'c')).toBe('lista');
  });

  it('resumenSegmento: los tres modos, con y sin los nombres de las opciones', () => {
    expect(resumenSegmento({ modo: 'manual', leadIds: ['a', 'b'] })).toBe('Leads elegidos a mano: 2 leads');
    expect(resumenSegmento({ modo: 'manual', leadIds: ['a'] })).toBe('Leads elegidos a mano: 1 lead');
    expect(resumenSegmento({ modo: 'pipeline', pipeline: { pipelineId: 'pi-1' } }, OPCIONES)).toBe(
      'Por pipeline y etapa: «Contact center [EJEMPLO]», todas las etapas',
    );
    expect(resumenSegmento({ modo: 'pipeline', pipeline: { pipelineId: 'pi-1', etapaIds: ['e-1', 'e-2'] } }, OPCIONES)).toBe(
      'Por pipeline y etapa: «Contact center [EJEMPLO]», Nuevo y Interesado',
    );
    expect(resumenSegmento({ modo: 'pipeline', pipeline: { pipelineId: 'pi-1', etapaIds: ['e-1', 'e-2'] } })).toBe('Por pipeline y etapa: un pipeline, 2 etapas');
    expect(resumenSegmento({ modo: 'filtros', filtros: {} })).toBe('Por filtros: todos los leads');
    expect(
      resumenSegmento(
        { modo: 'filtros', filtros: { servicioIds: ['pr-1'], ultimoContactoHasta: '2026-10-15', etiquetas: ['seguimiento'] } },
        OPCIONES,
      ),
    ).toBe('Por filtros: etiqueta seguimiento · servicio Asesoría inicial [EJEMPLO] · último contacto hasta el 15/10/2026');
    expect(resumenSegmento({ modo: 'filtros', filtros: { servicioIds: ['x', 'y'] } })).toBe('Por filtros: 2 servicios');
  });
});

describe('ChatwootCampanasService · la sesión de ', () => {
  const JWT = (expSeg: number): string => `x.${btoa(JSON.stringify({ exp: expSeg }))}.y`;
  const ahoraSeg = (): number => Math.floor(Date.now() / 1000);

  function montarServicio(sesion: Record<string, unknown>): { servicio: ChatwootCampanasService; segmentos: jasmine.Spy } {
    const segmentos = jasmine.createSpy('segmentos').and.returnValue(of({ items: SEGMENTOS }));
    TestBed.configureTestingModule({
      providers: [
        { provide: SesionService, useValue: sesion },
        { provide: SegmentacionCampanasService, useValue: { segmentos, opciones: () => of(OPCIONES), vistaPrevia: () => of(ALCANCE) } },
      ],
    });
    return { servicio: TestBed.inject(ChatwootCampanasService), segmentos };
  }

  it('sin token: SinSesion y no se pide nada', done => {
    const { servicio, segmentos } = montarServicio({ token: () => null });
    servicio.segmentos().subscribe({
      error: (error: unknown) => {
        expect(error instanceof SinSesion).toBeTrue();
        expect(segmentos).not.toHaveBeenCalled();
        done();
      },
    });
  });

  it('con el token vigente y el usuario cargado no renueva; sin usuario, lo recupera del CRM', done => {
    const renovar = jasmine.createSpy('renovar');
    const recuperarSesion = jasmine.createSpy('recuperarSesion').and.returnValue(of({ usuario: USUARIO(['campana:leer']), cuentaActiva: null }));
    let cargado: UsuarioVista | null = null;
    const { servicio } = montarServicio({ token: () => JWT(ahoraSeg() + 600), refresco: () => 'r', renovar, usuario: () => cargado, recuperarSesion });
    servicio.usuario().subscribe(u => {
      expect(u.permisos).toEqual(['campana:leer']);
      expect(recuperarSesion).toHaveBeenCalledTimes(1);
      cargado = u;
      servicio.usuario().subscribe(() => {
        expect(recuperarSesion).toHaveBeenCalledTimes(1);
        expect(renovar).not.toHaveBeenCalled();
        done();
      });
    });
  });

  it('con el token por vencer renueva antes de pedir; si la API rechaza la renovación es SinSesion', done => {
    // Como `SesionService`: al renovar queda guardado el usuario que devolvió el CRM.
    let cargado: UsuarioVista | null = null;
    const renovar = jasmine.createSpy('renovar').and.callFake(() => {
      cargado = USUARIO(['campana:leer']);
      return of('a');
    });
    const { servicio, segmentos } = montarServicio({ token: () => JWT(ahoraSeg() + 5), refresco: () => 'r', renovar, usuario: () => cargado });
    servicio.segmentos().subscribe(() => {
      expect(renovar).toHaveBeenCalledTimes(1);
      expect(segmentos).toHaveBeenCalledTimes(1);
      renovar.and.returnValue(throwError(() => new SesionPerdida()));
      servicio.segmentos().subscribe({
        error: (error: unknown) => {
          expect(error instanceof SinSesion).toBeTrue();
          expect(segmentos).toHaveBeenCalledTimes(1);
          done();
        },
      });
    });
  });

  it('con el token por vencer y el servidor sin responder: el fallo pasa tal cual y la sesión no se borra', done => {
    const caido = new HttpErrorResponse({ status: 504 });
    const limpiar = jasmine.createSpy('limpiar');
    const { servicio, segmentos } = montarServicio({ token: () => JWT(ahoraSeg() + 5), refresco: () => 'r', renovar: () => throwError(() => caido), limpiar, usuario: () => null });
    servicio.segmentos().subscribe({
      error: (error: unknown) => {
        expect(error).toBe(caido);
        expect(limpiar).not.toHaveBeenCalled();
        expect(segmentos).not.toHaveBeenCalled();
        done();
      },
    });
  });

  it('un 401 al recuperar el usuario es SinSesion; otro error pasa tal cual', done => {
    let fallo: unknown = { status: 401 };
    const { servicio } = montarServicio({
      token: () => JWT(ahoraSeg() + 600),
      usuario: () => null,
      recuperarSesion: () => throwError(() => fallo),
    });
    servicio.usuario().subscribe({
      error: (error: unknown) => {
        expect(error instanceof SinSesion).toBeTrue();
        fallo = { status: 500 };
        servicio.usuario().subscribe({
          error: (otro: unknown) => {
            expect(otro).toEqual({ status: 500 });
            done();
          },
        });
      },
    });
  });
});
