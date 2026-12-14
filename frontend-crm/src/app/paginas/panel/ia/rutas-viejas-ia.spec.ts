import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router, provideRouter, type Route } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { map, of, throwError, timer } from 'rxjs';
import { routes } from '../../../app.routes';
import { ChatwootPromptIaService } from '../../chatwoot-prompt-ia/chatwoot-prompt-ia.service';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { RespuestasIaService } from '../respuestas-ia/respuestas-ia.service';
import { ClavesApiService } from '../claves/claves.service';
import { mfaFalso, ROLES, sesionFalsa, type Rol } from './ia-pruebas.spec';
import { ENTRADAS_IA, entradaIa } from './ia-secciones';
import { CARGAR_SECCION_IA, RUTAS_IA } from './ia.routes';
import { RUTAS_VIEJAS_IA, SECCIONES_IA_QUITADAS, SECCIONES_IA_RENOMBRADAS, rutaDeTitulo } from './rutas-viejas-ia';
import { origenDeRuta } from './transparencia/origen-crm';

/**
 * Las rutas viejas de lo que pasó a la categoría «Inteligencia artificial»
 * llevan a la sección y pestaña nuevas: ningún enlace guardado
 * se rompe, y quien no tiene el permiso de esa parte no gana nada (cae en lo
 * que sí puede abrir, como antes caía en el inicio). Se prueba con las rutas
 * reales del panel (`app.routes.ts` y `ia.routes.ts`), sin la sesión real.
 */

const SIN_SEGUNDO_FACTOR = 'Las claves de API exigen el segundo factor activo. Actívalo en Ajustes → Seguridad y vuelve.';

const hijosPanel = (): Route[] => routes.find(r => r.path === 'panel')!.children!;

describe('Rutas viejas de IA: siguen llevando a su sitio', () => {
  it('ya no cargan su pantalla suelta: redirigen a la sección nueva', () => {
    const porRuta = new Map(hijosPanel().map(r => [r.path, r]));
    expect(porRuta.get('prompt-ia')?.redirectTo).toBe('/panel/ia/que-ve-la-ia?vista=prompt');
    expect(porRuta.get('respuestas-ia')?.redirectTo).toBe('/panel/ia/que-hizo-la-ia?vista=respuestas');
    expect(porRuta.get('claves')?.redirectTo).toBe('/panel/ia/proveedores-y-claves');
    for (const r of RUTAS_VIEJAS_IA) {
      expect(porRuta.get(r.ruta)?.loadComponent).withContext(r.ruta).toBeUndefined();
    }
  });

  /** Navega con las rutas reales de la categoría y las redirecciones reales, como un rol dado. */
  async function navegar(rol: Rol, url: string, sesionTardia = false): Promise<{ url: string; raiz: HTMLElement }> {
    // Con `sesionTardia`, como al abrir el panel en una pestaña nueva: los permisos
    // llegan cuando la guarda del panel termina de leer la sesión (authGuard).
    const permisos: string[] = sesionTardia ? [] : [...ROLES[rol]];
    const cargarSesion = () =>
      timer(5).pipe(
        map(() => {
          permisos.splice(0, permisos.length, ...ROLES[rol]);
          return true;
        }),
      );
    const reales = hijosPanel().filter(r => r.path === 'ia' || RUTAS_VIEJAS_IA.some(v => v.ruta === r.path));
    const vista = {
      consultadoEn: '2026-11-16T12:00:00.000Z',
      generadoEn: '2026-11-16T12:00:00.000Z',
      sha: 'abc1234',
      shaMotivo: null,
      modelo: { modo: 'produccion', nombre: 'agente', nota: '' },
      cerebro: { cargado: false, version: null, huella: null, motivo: 'sin cerebro [EJEMPLO]', conteo: null },
      prompt: { texto: 'x', secciones: [], ajustes: { tono: 'calido', costoAsesoriaCop: 0 }, marcadores: [], variantes: [], despues: [] },
      reglas: [],
      cadenaMotor: [],
      interruptores: [],
      interruptoresOmitidos: 0,
    };
    TestBed.configureTestingModule({
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'panel', canActivate: [cargarSesion], children: [{ path: '', children: [] }, ...reales] }]),
        { provide: SesionService, useValue: sesionFalsa(permisos) },
        { provide: MfaService, useValue: mfaFalso('activo') },
        { provide: NotificadorService, useValue: { exito: () => undefined, aviso: () => undefined, error: () => undefined } },
        { provide: MatDialog, useValue: { open: () => ({ afterClosed: () => of(false) }) } },
        { provide: ChatwootPromptIaService, useValue: { vista: () => of(vista) } },
        {
          provide: RespuestasIaService,
          useValue: {
            listar: () => of({ items: [], desde: '2026-11-09', hasta: '2026-11-15', siguiente: null, conversacionesEnRango: 0, conversacionesLeidas: 0, conversacionesConError: 0, sincronizacion: null }),
            enlace: () => null,
          },
        },
        {
          provide: ClavesApiService,
          useValue: {
            // Lo que responde la API a quien no tiene el segundo factor activo.
            vista: () => throwError(() => ({ codigo: 'prohibido', mensaje: SIN_SEGUNDO_FACTOR, detalles: [], solicitudId: null, estado: 403 })),
            solicitar: () => of(null),
          },
        },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    return { url: TestBed.inject(Router).url, raiz: harness.fixture.nativeElement as HTMLElement };
  }

  it('/panel/prompt-ia lleva a «Qué ve la IA», pestaña del prompt (Supervisión)', async () => {
    const r = await navegar('supervisor', '/panel/prompt-ia');
    expect(r.url).toBe('/panel/ia/que-ve-la-ia?vista=prompt');
    expect(r.raiz.querySelector('app-chatwoot-prompt-ia')).not.toBeNull();
  });

  it('/panel/respuestas-ia lleva a «Qué hizo la IA», pestaña de respuestas (rol IA)', async () => {
    const r = await navegar('ia', '/panel/respuestas-ia');
    expect(r.url).toBe('/panel/ia/que-hizo-la-ia?vista=respuestas');
    expect(r.raiz.querySelector('app-respuestas-ia')).not.toBeNull();
  });

  it('/panel/claves lleva a «Proveedores y claves» (Administración); sin segundo factor, lo dice la API como antes', async () => {
    const r = await navegar('admin', '/panel/claves');
    expect(r.url).toBe('/panel/ia/proveedores-y-claves');
    expect(r.raiz.querySelector('app-servicios-claves')).not.toBeNull();
    expect(r.raiz.querySelector('[data-prueba="mensaje-prohibido"]')?.textContent).toContain(SIN_SEGUNDO_FACTOR);
  });

  it('sin ia:gestionar, ninguna ruta vieja ni nueva del módulo se abre: todas llevan al inicio', async () => {
    const urls = ['/panel/prompt-ia', '/panel/claves', '/panel/modelo-agente', '/panel/ia', ...ENTRADAS_IA.map(e => `/panel/ia/${e.ruta}`)];
    for (const u of urls) {
      TestBed.resetTestingModule();
      expect((await navegar('ninguno', u)).url).withContext(u).toBe('/panel');
    }
  });

  it('/panel/ia abierto en una pestaña nueva espera la sesión y entra en la primera sección (antes caía en el inicio)', async () => {
    expect((await navegar('admin', '/panel/ia', true)).url).toBe('/panel/ia/comportamiento');
    TestBed.resetTestingModule();
    expect((await navegar('ia', '/panel/ia', true)).url).toBe('/panel/ia/comportamiento');
    TestBed.resetTestingModule();
    expect((await navegar('ninguno', '/panel/ia', true)).url).toBe('/panel');
  });

  it('las rutas viejas también esperan la sesión al abrirse en una pestaña nueva', async () => {
    const r = await navegar('supervisor', '/panel/respuestas-ia', true);
    expect(r.url).toBe('/panel/ia/que-hizo-la-ia?vista=respuestas');
    expect(r.raiz.querySelector('app-respuestas-ia')).not.toBeNull();
  });

  it('sin ninguna sección, al inicio del panel (como antes)', async () => {
    const r = await navegar('ninguno', '/panel/respuestas-ia');
    expect(r.url).toBe('/panel');
  });

  it('las rutas de sección de antes llevan a la de su título, con su consulta', async () => {
    const casos: [string, string][] = [
      ['/panel/ia/datos-personales', '/panel/ia/solicitudes-de-datos'],
      ['/panel/ia/datos-agendar', '/panel/ia/datos-para-agendar'],
      ['/panel/ia/preguntas', '/panel/ia/preguntas-sin-respuesta'],
      ['/panel/ia/modelo', '/panel/ia/modelo-y-proteccion'],
      ['/panel/ia/historial', '/panel/ia/historial-de-versiones'],
      ['/panel/ia/que-ve?vista=prompt', '/panel/ia/que-ve-la-ia?vista=prompt'],
      ['/panel/ia/que-hizo?conversacion=1024', '/panel/ia/que-hizo-la-ia?conversacion=1024'],
      ['/panel/ia/que-ve-el-agente?vista=prompt', '/panel/ia/que-ve-la-ia?vista=prompt'],
      ['/panel/ia/que-hizo-el-agente?conversacion=1024', '/panel/ia/que-hizo-la-ia?conversacion=1024'],
      ['/panel/ia/protocolos-del-agente', '/panel/ia/protocolos-de-la-ia'],
      ['/panel/modelo-agente', '/panel/ia/modelo-y-proteccion'],
    ];
    for (const [vieja, nueva] of casos) {
      TestBed.resetTestingModule();
      expect((await navegar('admin', vieja)).url).withContext(vieja).toBe(nueva);
    }
  });
});

/**
 * Las rutas dicen lo que hay en la pantalla: cada sección se
 * llama como su título del menú lateral, sin tildes y con guiones. Si alguien
 * cambia un título o una ruta sin el otro, esta prueba falla.
 */
describe('Inteligencia artificial: ruta = título de la sección', () => {
  /** La tabla título → ruta, tal como queda. */
  const TABLA: [string, string][] = [
    ['Comportamiento', 'comportamiento'],
    ['Voz y fotos', 'voz-y-fotos'],
    ['Mensajes fijos', 'mensajes-fijos'],
    ['Protocolos de la IA', 'protocolos-de-la-ia'],
    ['Responsables', 'responsables'],
    ['Alertas al turno', 'alertas-al-turno'],
    ['Datos del negocio', 'datos-del-negocio'],
    ['Asesoría', 'asesoria'],
    ['Material para enviar', 'material-para-enviar'],
    ['Respuestas rápidas de Chatwoot', 'respuestas-rapidas-de-chatwoot'],
    ['Conocimiento del negocio', 'conocimiento-del-negocio'],
    ['Preguntas sin respuesta', 'preguntas-sin-respuesta'],
    ['Asistente de documentos', 'asistente-de-documentos'],
    ['Datos para agendar', 'datos-para-agendar'],
    ['Solicitudes de datos', 'solicitudes-de-datos'],
    ['Probar', 'probar'],
    ['Qué ve la IA', 'que-ve-la-ia'],
    ['Qué hizo la IA', 'que-hizo-la-ia'],
    ['Historial de versiones', 'historial-de-versiones'],
    ['Modelo y protección', 'modelo-y-proteccion'],
    ['Proveedores y claves', 'proveedores-y-claves'],
    ['Avanzado (plataforma)', 'avanzado-plataforma'],
  ];

  it('cada ruta es su título sin tildes y con guiones', () => {
    for (const e of ENTRADAS_IA) expect(e.ruta).withContext(e.titulo).toBe(rutaDeTitulo(e.titulo));
  });

  it('la tabla título → ruta es la del menú lateral, en su orden', () => {
    expect(ENTRADAS_IA.map(e => [e.titulo, e.ruta])).toEqual(TABLA);
  });

  it('«Profesionales y catálogo» ya no es una sección: su ruta lleva a «Servicios»', () => {
    const hijos = RUTAS_IA[0].children ?? [];
    for (const vieja of ['profesionales', 'profesionales-y-catalogo']) {
      expect(entradaIa(vieja)).withContext(vieja).toBeUndefined();
      expect(hijos.find(r => r.path === vieja)?.redirectTo).withContext(vieja).toBe('/panel/servicios');
    }
    expect(Object.keys(SECCIONES_IA_QUITADAS).sort()).toEqual(['horarios', 'profesionales', 'profesionales-y-catalogo']);
  });

  it('«Horarios» ya no es una sección: su ruta lleva al horario del negocio, en «Agenda»', () => {
    const hijos = RUTAS_IA[0].children ?? [];
    expect(entradaIa('horarios')).toBeUndefined();
    expect(hijos.find(r => r.path === 'horarios')?.redirectTo).toBe('/panel/agenda/ia?ver=reglas');
    // Lo que era solo de la IA (cuándo responde, la espera y el seguimiento) sigue marcado en «Comportamiento».
    expect(entradaIa('comportamiento')?.claves).toContain('horarios');
  });

  it('cada sección tiene su pantalla, y ninguna ruta vieja pisa una nueva', () => {
    for (const e of ENTRADAS_IA) expect(CARGAR_SECCION_IA[e.ruta]).withContext(e.ruta).toBeDefined();
    expect(Object.keys(CARGAR_SECCION_IA).sort()).toEqual(ENTRADAS_IA.map(e => e.ruta).sort());
    for (const [vieja, nueva] of Object.entries(SECCIONES_IA_RENOMBRADAS)) {
      expect(entradaIa(vieja)).withContext(vieja).toBeUndefined();
      expect(entradaIa(nueva)).withContext(nueva).toBeDefined();
    }
  });

  it('«Qué ve la IA» enlaza a secciones que existen', () => {
    for (const ruta of ['comportamiento', 'protocolos-de-la-ia', 'conocimiento-del-negocio', 'datos-para-agendar', 'voz-y-fotos']) {
      expect(origenDeRuta(ruta).ruta).withContext(ruta).toBe(ruta);
    }
  });
});
