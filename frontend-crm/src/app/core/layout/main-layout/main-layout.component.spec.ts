import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateModule } from '@ngx-translate/core';
import { MATRIZ_ROLES, PERMISOS_DE_SESION, ROLES_NEGOCIO, type CodigoRolNegocio } from '@bizzgrowth-crm/contratos';
import { of } from 'rxjs';
import { CuentasService } from '../../shared/services/cuentas.service';
import { InactivityService } from '../../shared/services/inactivity.service';
import { SesionService } from '../../shared/services/sesion.service';
import { MainLayoutComponent } from './main-layout.component';

@Component({ standalone: true, template: '' })
class PantallaVacia {}

/**
 * Enlace activo del sidebar: la sección donde está la persona se marca (clase
 * y `aria-current="page"`), también en rutas hijas y con consulta, «Inicio»
 * solo en `/panel`, nada en rutas fuera del menú, y un grupo plegado se
 * despliega para que el activo se vea. Datos inventados.
 */
describe('MainLayoutComponent · enlace activo del sidebar', () => {
  const LLAVE_PLEGADOS = 'crm.menu.plegados';
  const PERMISOS = ['cliente:leer', 'lead:leer', 'usuario:leer', 'documento:leer', 'documento:administrar'];

  beforeEach(() => localStorage.removeItem(LLAVE_PLEGADOS));
  afterEach(() => localStorage.removeItem(LLAVE_PLEGADOS));

  async function abrir(): Promise<RouterTestingHarness> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([
          {
            path: 'panel',
            component: MainLayoutComponent,
            children: [
              { path: '', component: PantallaVacia },
              { path: 'leads', component: PantallaVacia },
              { path: 'clientes', component: PantallaVacia },
              { path: 'clientes/:id', component: PantallaVacia },
              { path: 'usuarios', component: PantallaVacia },
              { path: 'ajustes', component: PantallaVacia },
              { path: 'documentos', component: PantallaVacia },
              { path: 'documentos/configuracion', component: PantallaVacia },
            ],
          },
        ]),
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'owner', permisos: PERMISOS, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (permiso: string) => PERMISOS.includes(permiso),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        // El cierre por inactividad no es lo que se prueba aquí.
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
    return RouterTestingHarness.create();
  }

  /** Navega y espera a que `routerLinkActive` aplique la clase (va en una microtarea). */
  async function ir(harness: RouterTestingHarness, url: string): Promise<HTMLElement> {
    await harness.navigateByUrl(url);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  }

  const enlace = (raiz: HTMLElement, ruta: string) => raiz.querySelector<HTMLAnchorElement>(`a.barra__enlace[href="${ruta}"]`);
  const activos = (raiz: HTMLElement) => raiz.querySelectorAll('.barra__enlace--activo');

  it('en /panel/leads marca «Leads» con la clase y aria-current="page", y no «Inicio»', async () => {
    const raiz = await ir(await abrir(), '/panel/leads');
    const leads = enlace(raiz, '/panel/leads');
    const inicio = enlace(raiz, '/panel');

    expect(leads?.classList).toContain('barra__enlace--activo');
    expect(leads?.getAttribute('aria-current')).toBe('page');
    expect(inicio).not.toBeNull();
    expect(inicio?.classList).not.toContain('barra__enlace--activo');
    expect(inicio?.hasAttribute('aria-current')).toBeFalse();
    expect(activos(raiz).length).toBe(1);
  });

  it('las rutas hijas y con consulta marcan su sección: /panel/clientes/123 y /panel/leads?ficha=…', async () => {
    const harness = await abrir();
    let raiz = await ir(harness, '/panel/clientes/123');
    expect(enlace(raiz, '/panel/clientes')?.classList).toContain('barra__enlace--activo');
    expect(activos(raiz).length).toBe(1);

    raiz = await ir(harness, '/panel/leads?ficha=abc');
    expect(enlace(raiz, '/panel/leads')?.classList).toContain('barra__enlace--activo');
    expect(enlace(raiz, '/panel/clientes')?.classList).not.toContain('barra__enlace--activo');
    expect(activos(raiz).length).toBe(1);
  });

  it('en /panel solo «Inicio» queda activo', async () => {
    const raiz = await ir(await abrir(), '/panel');
    expect(enlace(raiz, '/panel')?.getAttribute('aria-current')).toBe('page');
    expect(activos(raiz).length).toBe(1);
  });

  it('una pestaña de un módulo enciende solo su módulo: /panel/documentos/configuracion marca «Documentos» y nada más', async () => {
    const raiz = await ir(await abrir(), '/panel/documentos/configuracion');
    expect(enlace(raiz, '/panel/documentos')?.classList).toContain('barra__enlace--activo');
    expect(activos(raiz).length).toBe(1);
    expect(enlace(raiz, '/panel/documentos/configuracion')).withContext('la configuración no tiene entrada propia').toBeNull();
  });

  it('una ruta fuera del menú («Mi cuenta») no marca nada', async () => {
    const raiz = await ir(await abrir(), '/panel/ajustes');
    expect(activos(raiz).length).toBe(0);
    expect(raiz.querySelector('.barra__enlace[aria-current]')).toBeNull();
  });

  it('si el grupo de la sección estaba plegado, se despliega para que el activo se vea', async () => {
    localStorage.setItem(LLAVE_PLEGADOS, JSON.stringify(['PANEL.GRUPO_ATENCION']));
    const raiz = await ir(await abrir(), '/panel/leads');
    const leads = enlace(raiz, '/panel/leads');

    expect(leads?.classList).toContain('barra__enlace--activo');
    expect(leads?.closest('.barra__envoltorio')?.classList).not.toContain('barra__envoltorio--plegado');
    expect(JSON.parse(localStorage.getItem(LLAVE_PLEGADOS) ?? '[]')).not.toContain('PANEL.GRUPO_ATENCION');
  });

  /**
   * Pantalla estrecha: la barra queda a la izquierda, plegada
   * (isotipo, botón de abrir e iconos); su botón abre el cajón con la barra
   * completa. Elegir una sección, Escape, el velo o el mismo botón lo cierran.
   * El ancho de la ventana no se puede fijar en la prueba: se fija `estrecho`
   * y se miran el estado y los manejadores; el CSS lo revisan las capturas.
   */
  describe('cajón en pantalla estrecha', () => {
    const LLAVE_BARRA = 'crm.menu.barra-plegada';
    afterEach(() => localStorage.removeItem(LLAVE_BARRA));

    function layout(harness: RouterTestingHarness): MainLayoutComponent {
      return harness.fixture.debugElement.query(By.directive(MainLayoutComponent)).componentInstance as MainLayoutComponent;
    }

    async function pintar(harness: RouterTestingHarness): Promise<HTMLElement> {
      harness.detectChanges();
      await harness.fixture.whenStable();
      harness.detectChanges();
      return harness.fixture.nativeElement as HTMLElement;
    }

    async function abrirEstrecho(ruta: string): Promise<{ harness: RouterTestingHarness; raiz: HTMLElement }> {
      const harness = await abrir();
      await ir(harness, ruta);
      layout(harness).estrecho.set(true);
      return { harness, raiz: await pintar(harness) };
    }

    it('cerrado se ve plegado con iconos, y su botón abre el cajón con aria-expanded', async () => {
      const { harness, raiz: inicial } = await abrirEstrecho('/panel/leads');
      let raiz = inicial;
      const barra = raiz.querySelector('#barra-lateral')!;
      expect(barra.classList).toContain('barra--plegada');
      expect(raiz.querySelectorAll('#barra-lateral .barra__enlace').length).toBeGreaterThan(0);
      expect(raiz.querySelector('.franja')).toBeNull();

      const boton = raiz.querySelector<HTMLButtonElement>('[data-plegar-menu]');
      expect(boton).not.toBeNull();
      expect(boton?.getAttribute('aria-expanded')).toBe('false');
      expect(boton?.getAttribute('aria-controls')).toBe('barra-lateral');

      boton!.click();
      raiz = await pintar(harness);
      expect(layout(harness).drawerAbierto()).toBeTrue();
      expect(boton?.getAttribute('aria-expanded')).toBe('true');
      expect(barra.classList).toContain('barra--abierta');
      expect(barra.classList).not.toContain('barra--plegada');
      expect(raiz.querySelector('[data-velo-menu]')).not.toBeNull();
    });

    it('elegir una sección cierra el cajón', async () => {
      const { harness } = await abrirEstrecho('/panel');
      layout(harness).abrirDrawer();
      let raiz = await pintar(harness);
      raiz.querySelector<HTMLAnchorElement>('a.barra__enlace[href="/panel/leads"]')!.click();
      raiz = await ir(harness, '/panel/leads');
      expect(layout(harness).drawerAbierto()).toBeFalse();
      expect(raiz.querySelector('[data-velo-menu]')).toBeNull();
    });

    it('Escape, el velo y el botón de la barra lo cierran', async () => {
      const { harness } = await abrirEstrecho('/panel/leads');
      const componente = layout(harness);

      componente.abrirDrawer();
      await pintar(harness);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(componente.drawerAbierto()).toBeFalse();

      componente.abrirDrawer();
      let raiz = await pintar(harness);
      raiz.querySelector<HTMLElement>('[data-velo-menu]')!.click();
      expect(componente.drawerAbierto()).toBeFalse();

      componente.abrirDrawer();
      raiz = await pintar(harness);
      raiz.querySelector<HTMLButtonElement>('[data-plegar-menu]')!.click();
      expect(componente.drawerAbierto()).toBeFalse();
    });

    it('el botón en pantalla estrecha no cambia la preferencia de escritorio', async () => {
      localStorage.setItem(LLAVE_BARRA, '1');
      const { harness } = await abrirEstrecho('/panel/leads');
      const componente = layout(harness);

      expect(componente.plegada()).toBeTrue();
      componente.alternarBarra();
      await pintar(harness);
      expect(componente.drawerAbierto()).toBeTrue();
      expect(componente.plegada()).toBeFalse();
      expect(localStorage.getItem(LLAVE_BARRA)).toBe('1');

      componente.cerrarDrawer();
      componente.estrecho.set(false);
      expect(componente.plegada()).toBeTrue();
    });
  });
});

/**
 * Leads y Pipeline, en «Atención»: «Pipeline» (temperatura) y «Leads por SLA» son vistas de Leads y no tienen entrada
 * propia; «Pipeline asesoras» se llama «Pipeline» y su ruta no cambia (la usan Chatwoot y su menú nativo). Datos
 * inventados.
 */
describe('MainLayoutComponent · Leads y Pipeline en Atención', () => {
  // `pipeline:administrar`: configurar el Pipeline ya no tiene entrada propia; `servicio:administrar`,
  // tampoco: «Catálogo y precios» vive en «Servicios».
  const TODOS = ['lead:leer', 'pipeline:leer', 'pipeline:administrar', 'campana:leer', 'servicio:leer', 'servicio:administrar'];

  async function comercial(): Promise<{ ruta: string; texto: string }[]> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'panel', component: MainLayoutComponent, children: [{ path: '', component: PantallaVacia }] }]),
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'user', permisos: TODOS, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (permiso: string) => TODOS.includes(permiso),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/panel');
    harness.detectChanges();
    const layout = harness.fixture.debugElement.query(By.directive(MainLayoutComponent)).componentInstance as MainLayoutComponent;
    todas = layout.gruposVisibles().flatMap(g => g.secciones.map(s => s.ruta));
    const grupo = layout.gruposVisibles().find(g => g.clave === 'PANEL.GRUPO_ATENCION');
    return (grupo?.secciones ?? []).map(s => ({ ruta: s.ruta, texto: s.texto ?? s.clave }));
  }

  /** Las rutas de todo el menú, de la última llamada a `comercial()`. */
  let todas: string[] = [];

  it('solo «Leads» y «Pipeline» (más lo demás del grupo); sin «Leads por SLA» ni el pipeline por temperatura', async () => {
    const entradas = await comercial();
    const rutas = entradas.map(e => e.ruta);
    expect(rutas).toContain('/panel/leads');
    expect(rutas).not.toContain('/panel/leads-sla');
    expect(rutas).not.toContain('/panel/pipeline');
    expect(entradas.map(e => e.texto)).not.toContain('Leads por SLA');
  });

  it('«Pipeline asesoras» se llama «Pipeline» y sigue en /panel/pipeline-asesoras', async () => {
    const entradas = await comercial();
    expect(entradas.find(e => e.ruta === '/panel/pipeline-asesoras')?.texto).toBe('Pipeline');
    expect(entradas.map(e => e.texto)).not.toContain('Pipeline asesoras');
  });

  it('un solo «Pipeline»: con `pipeline:administrar` no aparece «Configuración del pipeline»', async () => {
    const entradas = await comercial();
    expect(entradas.filter(e => e.ruta === '/panel/pipeline-asesoras').length).toBe(1);
    expect(todas).not.toContain('/panel/equipos');
  });

  it('un solo «Servicios»: con `servicio:administrar` no aparece «Catálogo y precios»', async () => {
    await comercial();
    expect(todas.filter(r => r === '/panel/servicios').length).toBe(1);
    expect(todas).not.toContain('/panel/catalogo-precios');
  });
});

/**
 * Con más de un negocio activa, la cabecera dice con cuál se trabaja; con una
 * sola no (pedido del usuario,: era ruido). Datos inventados.
 */
describe('MainLayoutComponent · negocio en la cabecera', () => {
  const negocio = (id: string, estado: string) => ({ id, nombre: `Negocio ${id} [EJEMPLO]`, zonaHoraria: 'America/Bogota', estado });

  async function abrir(items: ReturnType<typeof negocio>[], permisos: string[] = ['cliente:leer', 'cuenta:leer']): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'panel', component: MainLayoutComponent, children: [{ path: '', component: PantallaVacia }] }]),
        { provide: CuentasService, useValue: { listar: () => of({ items }) } },
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'owner', permisos, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => 'b',
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (permiso: string) => permisos.includes(permiso),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/panel');
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  }

  it('con dos activas muestra el nombre de la que se usa', async () => {
    const raiz = await abrir([negocio('a', 'activa'), negocio('b', 'activa')]);
    expect(raiz.querySelector('[data-negocio]')?.textContent?.trim()).toBe('Negocio b [EJEMPLO]');
  });

  it('con una sola activa no muestra nada', async () => {
    const raiz = await abrir([negocio('a', 'archivada'), negocio('b', 'activa')]);
    expect(raiz.querySelector('[data-negocio]')).toBeNull();
  });

  it('sin permiso para ver los negocios no las pide ni muestra nada', async () => {
    const raiz = await abrir([negocio('a', 'activa'), negocio('b', 'activa')], ['cliente:leer']);
    expect(raiz.querySelector('[data-negocio]')).toBeNull();
  });
});

/**
 * El menú por rol: cada rol ve solo sus módulos, siempre en el mismo orden y por grupos del trabajo del negocio, y
 * ninguna entrada queda deshabilitada (Pagos y Órdenes funcionan). Los
 * permisos salen de la matriz real (`MATRIZ_ROLES`). Datos inventados.
 */
describe('MainLayoutComponent · menú por rol', () => {
  async function abrir(permisos: string[]): Promise<{ layout: MainLayoutComponent; raiz: HTMLElement }> {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'panel', component: MainLayoutComponent, children: [{ path: '', component: PantallaVacia }] }]),
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'user', permisos, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (permiso: string) => permisos.includes(permiso),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/panel');
    harness.detectChanges();
    const layout = harness.fixture.debugElement.query(By.directive(MainLayoutComponent)).componentInstance as MainLayoutComponent;
    return { layout, raiz: harness.fixture.nativeElement as HTMLElement };
  }

  const delRol = (rol: CodigoRolNegocio): string[] => [...PERMISOS_DE_SESION, ...Object.keys(MATRIZ_ROLES[rol])];

  /** «Grupo: entrada, entrada» por grupo, sin la bandeja (depende de si hay Chatwoot configurado). */
  function menu(layout: MainLayoutComponent): string[] {
    return layout
      .gruposVisibles()
      .map(g => `${g.clave || '-'}: ${g.secciones.filter(s => !s.externa).map(s => s.texto ?? s.clave).join(', ')}`);
  }

  it('Gestión del negocio: lo del día primero; la configuración de cada módulo, dentro del módulo', async () => {
    const { layout } = await abrir(delRol('ADMIN'));
    expect(menu(layout)).toEqual([
      '-: PANEL.INICIO',
      'PANEL.GRUPO_ATENCION: PANEL.LEADS, Pipeline, PANEL.CLIENTES, PANEL.AGENDA, PANEL.SEGUIMIENTO',
      'PANEL.GRUPO_VENTAS: PANEL.PAGOS, PANEL.ORDENES, PANEL.CAMPANAS, Promociones',
      'PANEL.GRUPO_NEGOCIO: PANEL.SERVICIOS, Inventario, Documentos',
      'PANEL.GRUPO_IA: Inteligencia artificial',
      'PANEL.GRUPO_CONTROL: PANEL.EJECUTIVO, PANEL.AUDITORIA, Exportar datos',
      'PANEL.GRUPO_CONFIGURACION: PANEL.USUARIOS, Etiquetas de Chatwoot, Conexiones',
    ]);
  });

  it('Asesor comercial: lo de atender, agendar y vender, sin cobros, control ni configuración', async () => {
    const { layout } = await abrir(delRol('ASESOR'));
    expect(menu(layout)).toEqual([
      '-: PANEL.INICIO',
      'PANEL.GRUPO_ATENCION: PANEL.LEADS, Pipeline, PANEL.CLIENTES, PANEL.AGENDA, PANEL.SEGUIMIENTO',
      'PANEL.GRUPO_VENTAS: PANEL.CAMPANAS, Promociones',
      'PANEL.GRUPO_NEGOCIO: PANEL.SERVICIOS, Documentos',
    ]);
  });

  it('Profesional: sus clientes, su agenda y los documentos', async () => {
    const { layout } = await abrir(delRol('PROFESIONAL'));
    expect(menu(layout)).toEqual([
      '-: PANEL.INICIO',
      'PANEL.GRUPO_ATENCION: PANEL.CLIENTES, PANEL.AGENDA, PANEL.SEGUIMIENTO',
      'PANEL.GRUPO_NEGOCIO: PANEL.SERVICIOS, Documentos',
    ]);
  });

  it('sin entradas sueltas que ahora viven dentro de otro módulo (Para hoy, Confirmaciones, configuraciones)', async () => {
    const { layout } = await abrir(delRol('ADMIN'));
    const rutas = layout.gruposVisibles().flatMap(g => g.secciones.map(s => s.ruta));
    for (const ruta of ['/panel/para-hoy', '/panel/confirmaciones', '/panel/documentos/configuracion', '/panel/routing']) {
      expect(rutas).withContext(ruta).not.toContain(ruta);
    }
  });

  it('ninguna entrada queda deshabilitada: Pagos y Órdenes son enlaces que se abren', async () => {
    const { raiz } = await abrir(delRol('ADMIN'));
    expect(raiz.querySelector('[aria-disabled="true"]')).toBeNull();
    for (const ruta of ['/panel/pagos', '/panel/ordenes']) {
      expect(raiz.querySelector(`a.barra__enlace[href="${ruta}"]`)).withContext(ruta).not.toBeNull();
    }
  });

  it('cada entrada lleva un ícono propio (con la barra plegada solo se ven los íconos)', async () => {
    const todos = [...new Set(ROLES_NEGOCIO.flatMap(delRol)), 'cuenta:leer', 'conversacion:leer'];
    const { layout } = await abrir(todos);
    const iconos = layout.gruposVisibles().flatMap(g => g.secciones.map(s => s.icono));
    expect(new Set(iconos).size).withContext(iconos.join(', ')).toBe(iconos.length);
  });
});
