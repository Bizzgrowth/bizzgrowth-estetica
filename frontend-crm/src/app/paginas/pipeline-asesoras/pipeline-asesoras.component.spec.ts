import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router, provideRouter, type Route } from '@angular/router';
import { of, throwError } from 'rxjs';
import { PERMISO_PIPELINE, TARJETAS_POR_COLUMNA_PANEL, type AccionEtapaVista, type CodigoPermiso, type PipelineVista, type TableroPipeline } from '@bizzgrowth-crm/contratos';
import { routes } from '../../app.routes';
import { ConfirmarDialogComponent } from '../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { AccionesEtiquetaService } from './configuracion/acciones-etiqueta.service';
import { DisparadoresService } from './configuracion/disparadores.service';
import { EquiposPipelineService } from './configuracion/equipos.service';
import { DetalleEtapaComponent } from './detalle-etapa/detalle-etapa.component';
import { EliminarPipelineDialogComponent } from './eliminar-pipeline-dialog.component';
import { ModalPipelineComponent } from './modal-pipeline/modal-pipeline.component';
import { PipelineAsesorasComponent } from './pipeline-asesoras.component';
import { PipelineAsesorasService } from './pipeline-asesoras.service';
import { botonDelSelector, elegirOpcion, opcionesDelSelector, valorDelSelector } from '../../core/shared/components/selector/selector.testing';

/**
 * «Pipeline»: un solo módulo (pedido a;
 * ). Con `pipeline:leer` se ve y se mueve (Auditoría, solo
 * lectura, no mueve); con `pipeline:administrar`, en el mismo sitio, se crea,
 * edita, oculta y elimina el pipeline (menú «⋯»), se editan, ordenan y borran
 * sus etapas y sus disparadores (menú de cada columna), y se abren las vistas
 * «Equipos» y «Automatizaciones». Los diálogos tienen sus propias pruebas; aquí,
 * qué se abre con qué y qué ve cada sesión. Datos de ejemplo, sin personas
 * reales.
 */

const PIPELINE: PipelineVista = {
  id: 'p-1',
  nombre: 'Contact center',
  descripcion: 'Etapas provisionales, por confirmar con el negocio.',
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 0,
  etapas: [
    { id: 'e-val', nombre: 'Asesoría', orden: 0, color: '#385897', provisional: true, resultado: null },
    { id: 'e-pago', nombre: 'Pendiente de pago', orden: 1, color: '#d97706', provisional: true, resultado: null },
    { id: 'e-ya', nombre: 'Ya compró', orden: 2, color: '#0f766e', provisional: false, resultado: 'ganado' },
  ],
};

const RECEPCION: PipelineVista = {
  id: 'p-2',
  nombre: 'Recepción',
  descripcion: null,
  equipo: 'recepcion',
  tipoPersona: 'cliente',
  activo: false,
  orden: 1,
  etapas: [{ id: 'e-llego', nombre: 'Llegó', orden: 0, color: '#64748b', provisional: false, resultado: null }],
};

const TABLERO: TableroPipeline = {
  pipeline: PIPELINE,
  limitePorColumna: 50,
  columnas: [
    {
      etapa: PIPELINE.etapas[0],
      total: 2,
      personas: [
        { tipo: 'lead', id: 'l-1', nombre: 'Persona Ejemplo Uno', temperatura: 'caliente', desde: '2026-10-19T15:00:00.000Z', diasEnEtapa: 3, rutaCrm: '/panel/leads?ficha=l-1' },
        { tipo: 'lead', id: 'l-2', nombre: 'Persona Ejemplo Dos', temperatura: null, desde: '2026-10-22T15:00:00.000Z', diasEnEtapa: 0, rutaCrm: '/panel/leads?ficha=l-2' },
      ],
    },
    { etapa: PIPELINE.etapas[1], total: 0, personas: [] },
    { etapa: PIPELINE.etapas[2], total: 0, personas: [] },
  ],
};

/** Un pipeline recién creado, sin etapas. */
const VACIO: PipelineVista = { ...RECEPCION, id: 'p-vacio', nombre: 'Nuevo [EJEMPLO]', activo: true, etapas: [] };

const TABLERO_RECEPCION: TableroPipeline = {
  pipeline: RECEPCION,
  limitePorColumna: 50,
  columnas: [{ etapa: RECEPCION.etapas[0], total: 0, personas: [] }],
};

function accion(id: string, etapaId: string, activa = true): AccionEtapaVista {
  return { id, pipelineId: 'p-1', etapaId, tipo: 'etiqueta_chatwoot', nombre: `Disparador ${id}`, etiqueta: 'asesoria', url: null, activa };
}

const LEER = [PERMISO_PIPELINE.leer];
const CONFIGURAR = [PERMISO_PIPELINE.leer, PERMISO_PIPELINE.administrar];

describe('PipelineAsesorasComponent (un solo módulo: tablero y configuración)', () => {
  let fixture: ComponentFixture<PipelineAsesorasComponent>;
  /** Dobles del servicio y del notificador como espías sueltos (no métodos: `unbound-method`). */
  let servicio: Record<'listar' | 'tablero' | 'columna' | 'mover' | 'editarPipeline' | 'ordenarEtapas', jasmine.Spy>;
  let equipos: Record<'acciones' | 'equipos' | 'candidatos' | 'asesorasChatwoot' | 'estadoAcciones' | 'registro', jasmine.Spy>;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;
  /** `MatDialog.open`: devuelve lo que diga `alCerrar` (el modal o la confirmación). */
  let abrir: jasmine.Spy;
  let alCerrar: unknown;

  async function montar(permisos: CodigoPermiso[], pipelines: PipelineVista[] = [PIPELINE], opciones: { soloLectura?: boolean; url?: string } = {}): Promise<void> {
    servicio = {
      listar: jasmine.createSpy('listar').and.returnValue(of(pipelines)),
      tablero: jasmine
        .createSpy('tablero')
        .and.callFake((id: string) =>
          of(id === RECEPCION.id ? TABLERO_RECEPCION : id === VACIO.id ? { pipeline: VACIO, limitePorColumna: 50, columnas: [] } : TABLERO),
        ),
      columna: jasmine.createSpy('columna'),
      mover: jasmine.createSpy('mover').and.returnValue(of({ pipelineId: 'p-1', etapaId: 'e-pago', cambio: true, desde: '2026-10-22T16:00:00.000Z' })),
      editarPipeline: jasmine.createSpy('editarPipeline'),
      ordenarEtapas: jasmine.createSpy('ordenarEtapas').and.returnValue(of(PIPELINE)),
    };
    equipos = {
      acciones: jasmine.createSpy('acciones').and.returnValue(of([accion('a-1', 'e-val'), accion('a-2', 'e-val', false), accion('a-3', 'e-pago')])),
      equipos: jasmine.createSpy('equipos').and.returnValue(of([])),
      candidatos: jasmine.createSpy('candidatos').and.returnValue(of([])),
      asesorasChatwoot: jasmine.createSpy('asesorasChatwoot').and.returnValue(of({ chatwoot: { conectado: true, error: null }, agentes: [], usuarios: [] })),
      estadoAcciones: jasmine.createSpy('estadoAcciones').and.returnValue(of({ encendidas: false, interruptor: 'CRM_PIPELINE_ACCIONES', maxIntentos: 5 })),
      registro: jasmine.createSpy('registro').and.returnValue(of([])),
    };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    alCerrar = undefined;
    abrir = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(alCerrar) }));

    await TestBed.configureTestingModule({
      imports: [PipelineAsesorasComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: PipelineAsesorasService, useValue: servicio },
        { provide: EquiposPipelineService, useValue: equipos },
        { provide: AccionesEtiquetaService, useValue: { estado: () => throwError(() => new Error('sin datos')), reglas: () => of([]), registro: () => of([]) } },
        // los disparadores por mensaje (los prueba su spec).
        { provide: DisparadoresService, useValue: { estado: () => throwError(() => new Error('sin datos')), listar: () => of([]), opciones: () => of({ lineas: [], equipos: [], aviso: null }), registro: () => of([]) } },
        { provide: NotificadorService, useValue: notificador },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            soloLectura: () => opciones.soloLectura ?? false,
            usuario: signal({ id: 'u-1' }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();

    if (opciones.url) await TestBed.inject(Router).navigateByUrl(opciones.url);
    fixture = TestBed.createComponent(PipelineAsesorasComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const todos = (selector: string, dentro: ParentNode = raiz()) => Array.from(dentro.querySelectorAll<HTMLElement>(selector));
  const el = <T extends HTMLElement = HTMLElement>(selector: string, dentro: ParentNode = raiz()) => dentro.querySelector<T>(selector)!;
  const columna = (id: string) => el(`[data-prueba="columna"][data-etapa="${id}"]`);
  const texto = (nodo: Element | null | undefined) => nodo?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const ultimoDialogo = () => abrir.calls.mostRecent().args as [unknown, { data: unknown }];

  function elegir(selector: HTMLElement, valor: string): void {
    elegirOpcion(selector, undefined, valor);
    fixture.detectChanges();
  }

  function pulsar(boton: HTMLElement): void {
    boton.click();
    fixture.detectChanges();
  }

  /** Abre un menú «⋯» y pulsa una de sus opciones (el menú se pinta en la capa de Material, fuera del componente). */
  function opcionDeMenu(disparador: HTMLElement, prueba: string): HTMLButtonElement {
    pulsar(disparador);
    // El último menú abierto (uno que se cierra puede seguir un instante en la capa).
    const opcion = Array.from(document.querySelectorAll<HTMLButtonElement>(`.cdk-overlay-container [data-prueba="${prueba}"]`)).pop();
    expect(opcion).withContext(prueba).toBeDefined();
    return opcion!;
  }

  function elegirEnMenu(disparador: HTMLElement, prueba: string): void {
    pulsar(opcionDeMenu(disparador, prueba));
  }

  afterEach(() => {
    // Un menú que quedó abierto no debe pasar a la siguiente prueba.
    document.querySelectorAll('.cdk-overlay-container').forEach(capa => (capa.innerHTML = ''));
  });

  //**** Cabecera ****//

  it('se llama «Pipeline» y explica que el CRM coloca a cada lead y que también se mueve a mano', async () => {
    await montar(LEER);
    expect(texto(raiz().querySelector('h1'))).toBe('Pipeline');
    expect(texto(raiz().querySelector('.cabecera-pagina__descripcion'))).toBe(
      'Las etapas en las que trabaja cada equipo. El CRM coloca a cada lead según su conversación; también puedes moverlo a mano.',
    );
    expect(texto(raiz())).withContext('sin códigos internos ni demo en pantalla').not.toMatch(/\b(RN|P|D|T)-\d+|CRM_|\bdemo\b/i);
  });

  it('ya no manda a otro módulo: ni el botón «Crear o editar pipelines» ni la tabla de pipelines', async () => {
    await montar(CONFIGURAR, [PIPELINE, RECEPCION]);
    expect(raiz().querySelector('[data-prueba="ir-configuracion-pipeline"]')).toBeNull();
    expect(raiz().querySelector('a[href="/panel/equipos"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="lista-pipelines"]')).toBeNull();
    expect(texto(raiz())).not.toContain('Configuración del pipeline');
  });

  //**** Permisos: el panel solo muestra lo que la sesión puede hacer ****//

  it('con `pipeline:leer` se ve y se mueve, sin nada de configurar (ni vistas, ni menús, ni «Agregar etapa»)', async () => {
    await montar(LEER, [PIPELINE, RECEPCION]);
    expect(todos('[data-prueba="mover-a"]').length).toBeGreaterThan(0);
    for (const prueba of ['vistas', 'nuevo-pipeline', 'menu-pipeline', 'menu-etapa', 'agregar-etapa', 'conteo-disparadores', 'nota-oculto']) {
      expect(raiz().querySelector(`[data-prueba="${prueba}"]`)).withContext(prueba).toBeNull();
    }
    expect(equipos.acciones).withContext('no pide los disparadores').not.toHaveBeenCalled();
  });

  it('un rol de solo lectura (Auditoría) ve el tablero sin «Mover a…» ni «Mover», aunque traiga `pipeline:administrar`', async () => {
    await montar(CONFIGURAR, undefined, { soloLectura: true });
    expect(todos('[data-prueba="tarjeta"]').length).toBeGreaterThan(0);
    expect(todos('[data-prueba="mover-a"]').length).toBe(0);
    expect(todos('[data-prueba="mover"]').length).toBe(0);
    expect(raiz().querySelector('[data-prueba="nuevo-pipeline"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="menu-pipeline"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="menu-etapa"]')).toBeNull();
  });

  it('sin `pipeline:administrar`, `?vista=equipos` enseña el tablero (la vista no existe para esa sesión)', async () => {
    await montar(LEER, [PIPELINE], { url: '/?vista=equipos' });
    expect(raiz().querySelector('app-equipos')).toBeNull();
    expect(raiz().querySelector('[data-prueba="tablero"]')).not.toBeNull();
  });

  //**** Tablero ****//

  it('pinta una columna por etapa, en orden, con sus tarjetas, «provisional» y si cierra el lead', async () => {
    await montar(LEER);
    const columnas = todos('[data-prueba="columna"]');
    expect(columnas.map(c => texto(c.querySelector('h3')))).toEqual(['Asesoría', 'Pendiente de pago', 'Ya compró']);
    expect(columnas[0].querySelectorAll('[data-prueba="tarjeta"]').length).toBe(2);
    expect(columnas.map(c => c.querySelector('[data-prueba="provisional"]') !== null)).toEqual([true, true, false]);
    expect(texto(columnas[2].querySelector('[data-prueba="resultado"]'))).toBe('Cierra: venta lograda');
    const tarjeta = el('[data-persona="l-1"]');
    expect(tarjeta.textContent).toContain('Persona Ejemplo Uno');
    expect(tarjeta.textContent).toContain('Caliente');
    expect(tarjeta.textContent).toContain('3 días');
    expect(el('[data-prueba="descripcion"]').textContent).toContain('provisionales');
  });

  it('mover: elegir la etapa en «Mover a…» ya manda la persona, la etapa y la etapa que se veía (sin botón «Mover»)', async () => {
    await montar(LEER);
    const tarjeta = el('[data-persona="l-1"]');
    const selector = el('app-selector[data-prueba="mover-a"]', tarjeta);
    expect(raiz().querySelector(`label[for="${botonDelSelector(selector).id}"]`)?.textContent).toContain('Mover a');
    expect(opcionesDelSelector(selector).map(o => o.texto)).toEqual(['Mover a…', 'Pendiente de pago', 'Ya compró']);
    expect(tarjeta.querySelector('[data-prueba="mover"]')).withContext ('QA #13: sin botón aparte').toBeNull();
    elegir(selector, 'e-pago');
    expect(servicio.mover).toHaveBeenCalledOnceWith('p-1', { persona: { tipo: 'lead', id: 'l-1' }, etapaId: 'e-pago', desdeEtapaId: 'e-val' });
    expect(servicio.tablero).toHaveBeenCalledTimes(2);
    expect(notificador.exito).toHaveBeenCalled();
  });

  it('una persona está en un solo pipeline (v-07): «Mover a» ofrece las etapas de los otros pipelines activos de leads y la traslada allí', async () => {
    const marketing: PipelineVista = {
      ...PIPELINE,
      id: 'p-3',
      nombre: 'Marketing',
      equipo: 'marketing',
      orden: 1,
      etapas: [{ id: 'e-camp', nombre: 'Campaña', orden: 0, color: '#7c3aed', provisional: false, resultado: null }],
    };
    const apagado: PipelineVista = { ...marketing, id: 'p-4', nombre: 'Apagado', activo: false, etapas: [{ ...marketing.etapas[0], id: 'e-apagada' }] };
    const deClientes: PipelineVista = { ...marketing, id: 'p-5', nombre: 'Aplicaciones', tipoPersona: 'cliente', etapas: [{ ...marketing.etapas[0], id: 'e-aplicaciones' }] };
    await montar(LEER, [PIPELINE, marketing, apagado, deClientes]);
    servicio.mover.and.returnValue(of({ pipelineId: 'p-3', etapaId: 'e-camp', cambio: true, desde: '2026-10-22T16:00:00.000Z', pipelineAnteriorId: 'p-1' }));
    const tarjeta = el('[data-persona="l-1"]');
    const selector = el('app-selector[data-prueba="mover-a"]', tarjeta);
    expect(Array.from(selector.querySelectorAll('app-grupo-opciones')).map(g => g.getAttribute('aria-label'))).toEqual(['A otro pipeline: Marketing']);
    expect(opcionesDelSelector(selector).map(o => o.valor)).withContext('ni pipelines ocultos ni de clientes').toEqual(['', 'e-pago', 'e-ya', 'e-camp']);
    elegir(selector, 'e-camp');
    expect(servicio.mover).toHaveBeenCalledOnceWith('p-3', { persona: { tipo: 'lead', id: 'l-1' }, etapaId: 'e-camp', desdeEtapaId: 'e-val' });
    expect(String(notificador.exito.calls.mostRecent().args[0])).toContain('salió de Contact center');
  });

  //**** Selector del pipeline ****//

  it('el selector lista todos los pipelines (los ocultos, marcados) y enseña los datos del elegido', async () => {
    await montar(CONFIGURAR, [PIPELINE, RECEPCION]);
    const selector = el('app-selector[data-prueba="selector-pipeline"]');
    expect(opcionesDelSelector(selector).map(o => o.texto)).toEqual(['Contact center', 'Recepción (oculto)']);
    expect(valorDelSelector(selector)).toBe('p-1');
    const datos = el('[data-prueba="datos-pipeline"]');
    expect(texto(el('[data-prueba="equipo"]', datos))).toBe('Contact center');
    expect(texto(el('[data-prueba="tipo"]', datos))).toBe('Leads');
    expect(texto(el('[data-prueba="etapas"]', datos))).toBe('3 etapas');
    expect(texto(el('[data-prueba="estado"]', datos))).toBe('Visible');

    elegir(selector, 'p-2');
    expect(servicio.tablero).toHaveBeenCalledWith('p-2', TARJETAS_POR_COLUMNA_PANEL);
    expect(todos('[data-prueba="columna"]').length).toBe(1);
    expect(texto(el('[data-prueba="estado"]', el('[data-prueba="datos-pipeline"]')))).toBe('Oculto');
    expect(texto(el('[data-prueba="nota-oculto"]'))).toContain('No se borró nada');
  });

  // el tablero pide 20 por columna; «Ver más» trae las siguientes de esa etapa y las pone al final, sin repetir.
  it('con más personas que tarjetas, «Ver más» trae las siguientes de la etapa y las suma al final sin repetir', async () => {
    await montar(LEER);
    expect(servicio.tablero).toHaveBeenCalledWith('p-1', TARJETAS_POR_COLUMNA_PANEL);
    expect(columna('e-val').querySelector('[data-prueba="ver-mas"]')).withContext('2 de 2: no hay más').toBeNull();

    const tercera = { tipo: 'lead' as const, id: 'l-3', nombre: 'Persona Ejemplo Tres', temperatura: null, desde: '2026-10-23T15:00:00.000Z', diasEnEtapa: 0, rutaCrm: '/panel/leads?ficha=l-3' };
    servicio.tablero.and.returnValue(of({ ...TABLERO, columnas: [{ ...TABLERO.columnas[0], total: 3 }, ...TABLERO.columnas.slice(1)] }));
    servicio.columna.and.returnValue(of({ etapaId: 'e-val', total: 3, desde: 2, personas: [TABLERO.columnas[0].personas[1], tercera] }));
    fixture.componentInstance.cargarTablero();
    fixture.detectChanges();
    expect(texto(el('.pa-limite', columna('e-val')))).toBe('Se ven 2 de 3: las que llevan más tiempo.');
    pulsar(el('[data-prueba="ver-mas"]', columna('e-val')));
    expect(servicio.columna).toHaveBeenCalledOnceWith('p-1', 'e-val', 2, TARJETAS_POR_COLUMNA_PANEL);
    expect(todos('[data-prueba="tarjeta"]', columna('e-val')).map(t => t.getAttribute('data-persona'))).toEqual(['l-1', 'l-2', 'l-3']);
    expect(columna('e-val').querySelector('[data-prueba="ver-mas"]')).withContext('ya están las 3').toBeNull();
  });

  // la línea de WhatsApp de cada tarjeta y el filtro «Línea», que pide al servidor el tablero de esa línea.
  it('cada tarjeta dice por qué línea escribió y «Línea» vuelve a pedir el tablero (y «Ver más») con esa línea', async () => {
    const conLineas: TableroPipeline = {
      ...TABLERO,
      lineas: [
        { id: 6, nombre: 'Línea 304' },
        { id: 10, nombre: 'PXNDX' },
      ],
      columnas: [
        {
          ...TABLERO.columnas[0],
          total: 3,
          personas: [{ ...TABLERO.columnas[0].personas[0], lineas: [{ id: 10, nombre: 'PXNDX' }, { id: 6, nombre: 'Línea 304' }] }, TABLERO.columnas[0].personas[1]],
        },
        ...TABLERO.columnas.slice(1),
      ],
    };
    await montar(LEER);
    servicio.tablero.and.returnValue(of(conLineas));
    fixture.componentInstance.cargarTablero();
    fixture.detectChanges();
    const tarjetas = todos('[data-prueba="tarjeta"]', columna('e-val'));
    expect(todos('[data-linea]', tarjetas[0]).map(texto)).toEqual(['PXNDX', 'Línea 304']);
    expect(tarjetas[1]!.querySelector('[data-linea]')).toBeNull();

    const filtro = el('app-selector[data-prueba="filtro-linea"]');
    expect(opcionesDelSelector(filtro).map(o => o.texto)).toEqual(['Todas', 'Línea 304', 'PXNDX']);
    elegir(filtro, '10');
    expect(servicio.tablero).toHaveBeenCalledWith('p-1', TARJETAS_POR_COLUMNA_PANEL, '10');
    servicio.columna.and.returnValue(of({ etapaId: 'e-val', total: 3, desde: 2, personas: [] }));
    pulsar(el('[data-prueba="ver-mas"]', columna('e-val')));
    expect(servicio.columna).toHaveBeenCalledOnceWith('p-1', 'e-val', 2, TARJETAS_POR_COLUMNA_PANEL, '10');
  });

  it('`?pipeline=` abre ese pipeline (lo usan Chatwoot y sus enlaces)', async () => {
    await montar(LEER, [PIPELINE, RECEPCION], { url: '/?pipeline=p-2' });
    expect(servicio.tablero).toHaveBeenCalledOnceWith('p-2', TARJETAS_POR_COLUMNA_PANEL);
    expect(valorDelSelector(el('app-selector[data-prueba="selector-pipeline"]'))).toBe('p-2');
  });

  //**** Configurar el pipeline: «Nuevo» y menú «⋯» ****//

  it('«Nuevo pipeline» abre el modal vacío; creado, se abre en el tablero', async () => {
    await montar(CONFIGURAR, [PIPELINE]);
    alCerrar = RECEPCION;
    servicio.listar.and.returnValue(of([PIPELINE, RECEPCION]));
    pulsar(el('[data-prueba="nuevo-pipeline"]'));
    expect(ultimoDialogo()[0]).toBe(ModalPipelineComponent);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: null });
    expect(servicio.tablero).toHaveBeenCalledWith('p-2', TARJETAS_POR_COLUMNA_PANEL);
    expect(valorDelSelector(el('app-selector[data-prueba="selector-pipeline"]'))).toBe('p-2');
  });

  it('«⋯ › Editar pipeline y etapas» abre el modal del pipeline del tablero y, al cerrarlo, recarga', async () => {
    await montar(CONFIGURAR, [PIPELINE, RECEPCION]);
    const menu = el('[data-prueba="menu-pipeline"]');
    expect(menu.getAttribute('aria-label')).toBe('Opciones de Contact center');
    const opciones = (): string[] => todos('.cdk-overlay-container [mat-menu-item]', document).map(texto);
    pulsar(menu);
    expect(opciones()).toEqual(['Editar pipeline y etapas', 'Ocultar al equipo', 'Eliminar pipeline']);
    pulsar(document.querySelector<HTMLElement>('.cdk-overlay-container [data-prueba="editar-pipeline"]')!);
    expect(ultimoDialogo()[0]).toBe(ModalPipelineComponent);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: PIPELINE, foco: undefined });
    expect(servicio.listar).toHaveBeenCalledTimes(2);
  });

  it('«⋯ › Ocultar al equipo» pide confirmación y manda `activo: false`; el 409 del pipeline automático queda a la vista', async () => {
    await montar(CONFIGURAR, [PIPELINE, RECEPCION]);
    alCerrar = true;
    servicio.editarPipeline.and.returnValue(
      throwError(() => ({ codigo: 'conflicto', mensaje: 'Lo usa el pipeline automático.', detalles: [], solicitudId: null, estado: 409 })),
    );
    elegirEnMenu(el('[data-prueba="menu-pipeline"]'), 'alternar-activo');
    expect(ultimoDialogo()[0]).toBe(ConfirmarDialogComponent);
    expect(servicio.editarPipeline).toHaveBeenCalledOnceWith('p-1', { activo: false });
    const aviso = el('[data-prueba="aviso-lista"]');
    expect(aviso.getAttribute('role')).toBe('alert');
    expect(texto(aviso)).toBe('«Contact center»: Lo usa el pipeline automático.');
  });

  it('«⋯ › Mostrar al equipo» en uno oculto lo muestra sin confirmar y recarga', async () => {
    await montar(CONFIGURAR, [PIPELINE, RECEPCION], { url: '/?pipeline=p-2' });
    servicio.editarPipeline.and.returnValue(of({ ...RECEPCION, activo: true }));
    const opcion = opcionDeMenu(el('[data-prueba="menu-pipeline"]'), 'alternar-activo');
    expect(texto(opcion)).toBe('Mostrar al equipo');
    pulsar(opcion);
    expect(abrir).not.toHaveBeenCalled();
    expect(servicio.editarPipeline).toHaveBeenCalledOnceWith('p-2', { activo: true });
    expect(servicio.listar).toHaveBeenCalledTimes(2);
  });

  it('«⋯ › Eliminar pipeline» abre la confirmación por nombre y, eliminado, abre el pipeline al que pasaron sus personas', async () => {
    const ventas: PipelineVista = { ...PIPELINE, id: 'p-9', nombre: 'Ventas', orden: 2 };
    await montar(CONFIGURAR, [PIPELINE, ventas]);
    alCerrar = { pipelineId: 'p-1', nombre: 'Contact center', etapas: 3, personasMovidas: 2, destino: { pipelineId: 'p-9', pipelineNombre: 'Ventas', etapaId: 'e-val', etapaNombre: 'Asesoría' } };
    servicio.listar.and.returnValue(of([ventas]));
    elegirEnMenu(el('[data-prueba="menu-pipeline"]'), 'eliminar-pipeline');
    expect(ultimoDialogo()[0]).toBe(EliminarPipelineDialogComponent);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: PIPELINE });
    expect(notificador.exito).toHaveBeenCalledOnceWith('Pipeline «Contact center» eliminado. Sus 2 personas pasaron a «Ventas › Asesoría».');
    expect(valorDelSelector(el('app-selector[data-prueba="selector-pipeline"]'))).toBe('p-9');
  });

  //**** Configurar las etapas: menú de cada columna ****//

  it('cada columna tiene su menú: editar etapa, sus reglas, moverla y borrarla; la primera no va más a la izquierda', async () => {
    await montar(CONFIGURAR);
    const menu = el('[data-prueba="menu-etapa"]', columna('e-val'));
    expect(menu.getAttribute('aria-label')).toBe('Opciones de la etapa Asesoría');
    pulsar(menu);
    const opciones = todos('.cdk-overlay-container [mat-menu-item]', document);
    expect(opciones.map(texto)).toEqual(['Editar etapa', 'Reglas de la etapa', 'Mover a la izquierda', 'Mover a la derecha', 'Borrar etapa']);
    expect((opciones[2] as HTMLButtonElement).disabled).toBeTrue();
    expect((opciones[3] as HTMLButtonElement).disabled).toBeFalse();
  });

  it('«Editar etapa» abre el modal del pipeline en esa etapa; «Borrar etapa», en su confirmación (con destino para sus personas)', async () => {
    await montar(CONFIGURAR);
    elegirEnMenu(el('[data-prueba="menu-etapa"]', columna('e-pago')), 'editar-etapa');
    expect(ultimoDialogo()[0]).toBe(ModalPipelineComponent);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: PIPELINE, foco: { etapa: 'e-pago' } });
    elegirEnMenu(el('[data-prueba="menu-etapa"]', columna('e-val')), 'borrar-etapa');
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: PIPELINE, foco: { etapa: 'e-val', borrar: true } });
  });

  it('«Mover a la derecha» guarda el orden nuevo con todos los ids y recarga', async () => {
    await montar(CONFIGURAR);
    elegirEnMenu(el('[data-prueba="menu-etapa"]', columna('e-val')), 'mover-derecha');
    expect(servicio.ordenarEtapas).toHaveBeenCalledOnceWith('p-1', ['e-pago', 'e-val', 'e-ya']);
    expect(notificador.exito).toHaveBeenCalledWith('«Asesoría» se movió a la derecha.');
    expect(servicio.listar).toHaveBeenCalledTimes(2);
  });

  it('cada columna con reglas dice cuántas tiene; pulsarlo, el nombre de la etapa o «Reglas de la etapa» abren su detalle y recuentan al cerrar', async () => {
    await montar(CONFIGURAR);
    expect(equipos.acciones).toHaveBeenCalledOnceWith('p-1');
    expect(texto(el('[data-prueba="conteo-disparadores"]', columna('e-val')))).toBe('2 reglas (1 activa)');
    expect(texto(el('[data-prueba="conteo-disparadores"]', columna('e-pago')))).toBe('1 regla');
    // Sin reglas no se repite «Sin reglas» en la columna (se añaden desde el detalle de la etapa).
    expect(columna('e-ya').querySelector('[data-prueba="conteo-disparadores"]')).toBeNull();

    pulsar(el('[data-prueba="conteo-disparadores"]', columna('e-pago')));
    expect(ultimoDialogo()[0]).toBe(DetalleEtapaComponent);
    expect(ultimoDialogo()[1].data).toEqual(jasmine.objectContaining({ pipeline: PIPELINE, etapa: PIPELINE.etapas[1] }));
    expect(equipos.acciones).toHaveBeenCalledTimes(2);

    pulsar(el('[data-prueba="abrir-etapa"]', columna('e-val')));
    expect(ultimoDialogo()[1].data).toEqual(jasmine.objectContaining({ etapa: PIPELINE.etapas[0] }));

    elegirEnMenu(el('[data-prueba="menu-etapa"]', columna('e-ya')), 'disparadores');
    expect(ultimoDialogo()[1].data).toEqual(jasmine.objectContaining({ pipeline: PIPELINE, etapa: PIPELINE.etapas[2] }));
  });

  it('«Agregar etapa» al final del tablero abre el modal en una etapa nueva', async () => {
    await montar(CONFIGURAR);
    pulsar(el('[data-prueba="agregar-etapa"]'));
    expect(ultimoDialogo()[0]).toBe(ModalPipelineComponent);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: PIPELINE, foco: 'agregar' });
  });

  //**** Vacíos ****//

  it('sin pipelines: quien configura lo crea desde aquí; los demás saben a quién pedirlo', async () => {
    await montar(CONFIGURAR, []);
    expect(raiz().textContent).toContain('Todavía no hay pipelines');
    const accionVacio = todos('app-estado-vacio button').find(b => texto(b) === 'Nuevo pipeline');
    expect(accionVacio).withContext('botón del estado vacío').toBeDefined();
    pulsar(accionVacio!);
    expect(ultimoDialogo()[0]).toBe(ModalPipelineComponent);

    TestBed.resetTestingModule();
    await montar(LEER, []);
    expect(raiz().textContent).toContain('Pídele a quien administra el pipeline que cree uno.');
    expect(todos('app-estado-vacio button').length).toBe(0);
  });

  it('un pipeline sin etapas: quien configura agrega la primera desde aquí', async () => {
    await montar(CONFIGURAR, [VACIO]);
    expect(raiz().textContent).toContain('Este pipeline no tiene etapas');
    pulsar(todos('app-estado-vacio button').find(b => texto(b) === 'Agregar etapa')!);
    expect(ultimoDialogo()[1].data).toEqual({ pipeline: VACIO, foco: 'agregar' });
  });

  //**** Vistas: Equipos y Automatizaciones, en el mismo módulo ****//

  it('quien configura ve las vistas Tablero, Equipos y Automatizaciones; `?vista=` abre cada una', async () => {
    await montar(CONFIGURAR, [PIPELINE], { url: '/?vista=equipos' });
    const vistas = todos('[data-prueba="vistas"] a');
    expect(vistas.map(texto)).toEqual(['Tablero', 'Equipos', 'Automatizaciones']);
    expect(vistas.map(v => v.getAttribute('href'))).toEqual(['/panel/pipeline-asesoras', '/panel/pipeline-asesoras?vista=equipos', '/panel/pipeline-asesoras?vista=automatizaciones']);
    expect(vistas[1].getAttribute('aria-current')).toBe('page');
    expect(raiz().querySelector('app-equipos [data-prueba="equipos"]')).not.toBeNull();
    expect(raiz().querySelector('app-asesoras-chatwoot')).not.toBeNull();
    expect(raiz().querySelector('[data-prueba="tablero"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="nuevo-pipeline"]')).withContext('«Nuevo pipeline» va con el tablero').toBeNull();

    await TestBed.inject(Router).navigateByUrl('/?vista=automatizaciones');
    fixture.detectChanges();
    expect(raiz().querySelector('app-automatizaciones-pipeline [data-prueba="pestana-registro"]')).not.toBeNull();
    expect(raiz().querySelector('app-acciones-etiqueta')).not.toBeNull();
  });

  //**** La ruta vieja y el menú ****//

  it('la ruta vieja `/panel/equipos` lleva al Pipeline (un enlace guardado no se rompe)', () => {
    const panel = routes.find(r => r.path === 'panel');
    const vieja = (panel?.children ?? []).find((r: Route) => r.path === 'equipos');
    expect(vieja?.redirectTo).toBe('/panel/pipeline-asesoras');
    expect(vieja?.loadComponent).toBeUndefined();
  });

  //**** Responsive ****//

  for (const ancho of [360, 390, 768, 1280, 1440]) {
    it(`a ${ancho} px la barra del pipeline no se desborda y el tablero se desplaza dentro de su caja`, async () => {
      const largo: PipelineVista = { ...PIPELINE, nombre: 'Contact center de la línea principal con un nombre muy largo [EJEMPLO]' };
      const etapaLarga = { ...PIPELINE.etapas[1], nombre: 'Pendiente de pago del anticipo de la asesoría con profesional [EJEMPLO]' };
      await montar(CONFIGURAR, [largo, RECEPCION]);
      const columnas = TABLERO.columnas.map(c => (c.etapa.id === etapaLarga.id ? { ...c, etapa: etapaLarga } : c));
      servicio.tablero.and.returnValue(of({ ...TABLERO, pipeline: largo, columnas }));
      fixture.componentInstance.cargarTablero();
      raiz().style.display = 'block';
      raiz().style.width = `${ancho}px`;
      fixture.detectChanges();
      const barra = el('[data-prueba="barra-pipeline"]');
      expect(barra.scrollWidth).withContext('barra').toBeLessThanOrEqual(barra.clientWidth);
      const derecha = barra.getBoundingClientRect().right;
      for (const hijo of todos('.pa-selector, .pa-dato, [data-prueba="menu-pipeline"]', barra)) {
        expect(hijo.getBoundingClientRect().right).withContext(hijo.className).toBeLessThanOrEqual(derecha + 0.5);
      }
      expect(raiz().scrollWidth).withContext('la página').toBeLessThanOrEqual(ancho);
      // Lo visible de cada columna (nombre largo, conteo, menú, marcas) queda dentro de su tarjeta. No se mide
      // `scrollWidth`: la zona táctil de 48 px de Material es invisible y sobresale a propósito del botón.
      for (const col of todos('[data-prueba="columna"]')) {
        const caja = col.getBoundingClientRect();
        for (const pieza of todos('.pa-columna__titulo, .pa-conteo, .pa-columna__menu, .pa-provisional, .pa-cierra, .pa-disparadores, .pa-tarjeta', col)) {
          const r = pieza.getBoundingClientRect();
          expect(r.right).withContext(pieza.className).toBeLessThanOrEqual(caja.right + 0.5);
          expect(r.left).withContext(pieza.className).toBeGreaterThanOrEqual(caja.left - 0.5);
        }
      }
    });
  }
});
