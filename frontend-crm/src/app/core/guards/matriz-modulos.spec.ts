import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { EnvironmentInjector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { type ActivatedRouteSnapshot, type CanActivateFn, type Route, type RouterStateSnapshot, provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import {
  MATRIZ_ROLES,
  MODULOS,
  PERMISOS,
  PERMISOS_DE_SESION,
  ROLES_NEGOCIO,
  type CodigoPermiso,
  type CodigoRolNegocio,
} from '@bizzgrowth-crm/contratos';
import { routes } from '../../app.routes';
import { guardaCategoriaIa } from '../../paginas/panel/ia/ia.routes';
import { MainLayoutComponent } from '../layout/main-layout/main-layout.component';
import { InactivityService } from '../shared/services/inactivity.service';
import { SesionService } from '../shared/services/sesion.service';
import { MODULOS_PANEL } from '../shared/utilidades/modulos-panel';

/**
 * La matriz rol × módulo en el panel (080, «un permiso por módulo»): por cada rol de negocio de `MATRIZ_ROLES`, los
 * módulos que muestra el menú y las rutas que dejan pasar sus guardas son exactamente los de `MODULOS` cuyo permiso
 * tiene el rol. Y toda ruta con guarda abre con un solo permiso, que es el de un módulo de `MODULOS_PANEL`. La API se
 * comprueba en el backend con la misma matriz.
 */

const hijos: Route[] = routes.find(r => r.path === 'panel')?.children ?? [];
const conGuarda = hijos.filter(r => (r.canActivate?.length ?? 0) > 0 && r.path !== '');

/** Los permisos de una persona del equipo solo con ese rol: la sesión y lo que da el rol. */
function permisosDe(rol: CodigoRolNegocio): CodigoPermiso[] {
  return [...PERMISOS_DE_SESION, ...(Object.keys(MATRIZ_ROLES[rol]) as CodigoPermiso[])];
}

/**
 * Módulos de `MODULOS` cuya pantalla es una pestaña de otro módulo: tienen su ruta con su guarda, pero no su entrada en
 * el menú (la configuración vive dentro del módulo).
 */
const EN_PESTANA: readonly string[] = ['/panel/documentos/configuracion'];

/**
 * Pantallas dentro de un módulo, sin entrada propia en el menú: se llega desde la página del módulo y su ruta pide el
 * mismo permiso.: «Instagram y Facebook» pasa a ser parte de «Conexiones».:
 * «Horario de los profesionales», dentro de «Agenda y confirmaciones» (su API también pide `cita:leer`).:
 * «Lo que agenda la IA», la pestaña de la Agenda que reemplaza a los módulos «Agenda de la IA» y «Reglas de la agenda de
 * la IA» (dentro, la acción `agenda-ia:ver`, como su API).
 */
const PANTALLAS_DENTRO: readonly { ruta: string; permiso: CodigoPermiso }[] = [
  { ruta: '/panel/conexiones/instagram-facebook', permiso: 'conexiones:administrar' },
  // «Respuestas y reglas» (la de arriba es su ruta anterior, que abre la misma pantalla).
  { ruta: '/panel/conexiones/reglas-redes', permiso: 'conexiones:administrar' },
  { ruta: '/panel/agenda/horario-profesionales', permiso: 'cita:leer' },
  { ruta: '/panel/agenda/ia', permiso: 'cita:leer' },
  // «Por confirmar» (antes el módulo aparte «Confirmaciones»), pestaña de la Agenda con su mismo permiso.
  { ruta: '/panel/agenda/por-confirmar', permiso: 'cita:leer' },
  // La ficha de un documento (con «Preguntar a la IA»), dentro de «Documentos y vencimientos»; su API pide `documento:leer`.
  { ruta: '/panel/documentos/:id', permiso: 'documento:leer' },
];

/** Los módulos con pantalla que le tocan a quien tiene estos permisos. */
function suyos(permisos: readonly CodigoPermiso[]): string[] {
  return MODULOS.filter(m => m.ruta !== '' && permisos.includes(m.permiso)).map(m => m.ruta);
}

/** Lo que debe pintar el menú: sus módulos, menos los que son una pestaña de otro. */
function esperados(permisos: readonly CodigoPermiso[]): string[] {
  return suyos(permisos).filter(ruta => !EN_PESTANA.includes(ruta)).sort();
}

/** Las rutas que abren sus guardas: las de sus módulos (también las pestañas) y las pantallas dentro de ellos. */
function rutasEsperadas(permisos: readonly CodigoPermiso[]): string[] {
  return [...suyos(permisos), ...PANTALLAS_DENTRO.filter(p => permisos.includes(p.permiso)).map(p => p.ruta)].sort();
}

describe('Matriz rol × módulo en el panel', () => {
  let permisos: CodigoPermiso[] = [];

  function configurar(): void {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1', nombreCompleto: 'Persona Inventada', nombreCorto: null, rol: 'user', permisos, foto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            recienEntrado: signal(false),
            saliendo: signal(false),
            puede: (p: CodigoPermiso) => permisos.includes(p),
            bienvenidaVista: () => undefined,
            salidaVista: () => undefined,
            salir: () => null,
            marcarSalida: () => undefined,
          },
        },
        { provide: InactivityService, useValue: { iniciar: () => undefined, detener: () => undefined } },
      ],
    });
  }

  function correr(guardia: CanActivateFn): boolean {
    const resultado = runInInjectionContext(TestBed.inject(EnvironmentInjector), () =>
      guardia({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    );
    return resultado === true;
  }

  /** Las rutas del panel que abre quien tiene `permisos`, por sus guardas. */
  function rutasQueAbre(): string[] {
    const abiertas = conGuarda.filter(r => correr(r.canActivate![0] as CanActivateFn)).map(r => `/panel/${r.path}`);
    if (correr(guardaCategoriaIa)) abiertas.push('/panel/ia');
    return abiertas.sort();
  }

  /** Lo que pinta el menú (sin el Inicio, que es de todos, ni la bandeja, que vive en Chatwoot). */
  function menu(): string[] {
    const componente = TestBed.createComponent(MainLayoutComponent).componentInstance;
    return componente.gruposVisibles()
      .flatMap(grupo => grupo.secciones)
      .filter(seccion => !seccion.externa && seccion.ruta !== '/panel')
      .map(seccion => seccion.ruta)
      .sort();
  }

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: el menú y las rutas abren exactamente sus módulos`, () => {
      permisos = permisosDe(rol);
      configurar();
      const suyos = esperados(permisos);
      expect(menu()).withContext(`menú de ${rol}`).toEqual(suyos);
      expect(rutasQueAbre()).withContext(`rutas de ${rol}`).toEqual(rutasEsperadas(permisos));
    });
  }

  it('sin ningún rol, ni menú ni rutas', () => {
    permisos = [...PERMISOS_DE_SESION];
    configurar();
    expect(menu()).toEqual([]);
    expect(rutasQueAbre()).toEqual([]);
  });

  it('cada ruta con guarda abre con un solo permiso, el de su módulo en MODULOS_PANEL', () => {
    configurar();
    const deModulo = new Set<string>(MODULOS_PANEL.map(m => m.permiso));
    for (const ruta of conGuarda) {
      const abren = PERMISOS.filter(codigo => {
        permisos = [codigo];
        return correr(ruta.canActivate![0] as CanActivateFn);
      });
      expect(abren.length).withContext(`/panel/${ruta.path}: ${abren.join(', ')}`).toBe(1);
      expect(deModulo.has(abren[0])).withContext(`/panel/${ruta.path} abre con ${abren[0]}`).toBeTrue();
    }
  });

  it('cada módulo con pantalla tiene su ruta con guarda', () => {
    const rutas = new Set([...conGuarda.map(r => `/panel/${r.path}`), '/panel/ia']);
    for (const modulo of [...MODULOS_PANEL.filter(m => m.ruta !== ''), ...PANTALLAS_DENTRO]) {
      expect(rutas.has(modulo.ruta)).withContext(modulo.ruta).toBeTrue();
    }
  });
});
