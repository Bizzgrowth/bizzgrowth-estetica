import { TestBed } from '@angular/core/testing';
import { Router, UrlTree, provideRouter, type ActivatedRouteSnapshot, type RouterStateSnapshot } from '@angular/router';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { permisosIa } from './ia-estado.service';
import { ROLES, sesionFalsa, type Rol } from './ia-pruebas.spec';
import { AVISO_SECCION_PLATAFORMA, guardaCategoriaIa, guardaSeccionIa, irAPrimeraSeccionIa } from './ia.routes';
import { ENTRADAS_IA, enMenuIa, entradaIa, hayAlgunaSeccionIa, primeraRutaIa, seccionAbierta } from './ia-secciones';
import { pestanasQueHizo } from './transparencia/que-hizo-seccion.component';
import { pestanasQueVe } from './transparencia/que-ve-seccion.component';

/**
 * Un solo permiso para el módulo (
 * migración 074): con `ia:gestionar` se ve y se edita todo «Inteligencia
 * artificial»; sin él, el módulo no existe (no sale en el menú, las rutas
 * llevan al inicio y la API responde 403). No hay permisos por sección.
 */

const puede = (rol: Rol) => (c: string) => (ROLES[rol] as readonly string[]).includes(c);

describe('Inteligencia artificial: un solo permiso, ia:gestionar', () => {
  it('con ia:gestionar se abren todas las secciones del negocio y todas sus pestañas', () => {
    for (const rol of ['admin', 'supervisor', 'ia'] as Rol[]) {
      const p = permisosIa(puede(rol));
      expect(ENTRADAS_IA.filter(e => seccionAbierta(e, p)).map(e => e.ruta)).withContext(rol).toEqual(ENTRADAS_IA.filter(e => !e.soloPlataforma).map(e => e.ruta));
      expect(pestanasQueVe(p).map(t => t.clave)).withContext(rol).toEqual(['configuracion', 'prompt']);
      expect(pestanasQueHizo(p).map(t => t.clave)).withContext(rol).toEqual(['turnos', 'respuestas']);
      expect(hayAlgunaSeccionIa(puede(rol))).withContext(rol).toBeTrue();
      expect(primeraRutaIa(p)).withContext(rol).toBe('comportamiento');
    }
  });

  it('sin ia:gestionar no se abre nada, ni siquiera con permisos de otros módulos', () => {
    const p = permisosIa(puede('ninguno'));
    expect(ENTRADAS_IA.filter(e => seccionAbierta(e, p))).toEqual([]);
    expect(pestanasQueVe(p)).toEqual([]);
    expect(pestanasQueHizo(p)).toEqual([]);
    expect(hayAlgunaSeccionIa(puede('ninguno'))).toBeFalse();
    expect(primeraRutaIa(p)).toBeNull();
  });

  it('«Proveedores y claves» sale siempre en el menú con el permiso del módulo (el código de seguridad lo pide la pantalla al cambiar una clave)', () => {
    const p = permisosIa(puede('ia'));
    const claves = entradaIa('proveedores-y-claves')!;
    expect(seccionAbierta(claves, p)).toBeTrue();
    expect(enMenuIa(claves, p)).toBeTrue();
    expect(ENTRADAS_IA.filter(e => enMenuIa(e, p)).map(e => e.ruta)).toEqual(ENTRADAS_IA.filter(e => !e.soloPlataforma).map(e => e.ruta));
  });

  it('«Avanzado (plataforma)» solo existe para el perfil de la plataforma: el negocio no lo ve ni lo abre', () => {
    const avanzado = entradaIa('avanzado-plataforma')!;
    expect(avanzado.soloPlataforma).toBeTrue();
    expect(seccionAbierta(avanzado, permisosIa(puede('admin')))).toBeFalse();
    expect(enMenuIa(avanzado, permisosIa(puede('admin')))).toBeFalse();
    for (const rol of ['owner', 'admin']) {
      const p = permisosIa(puede('admin'), rol);
      expect(seccionAbierta(avanzado, p)).withContext(rol).toBeTrue();
      expect(enMenuIa(avanzado, p)).withContext(rol).toBeTrue();
    }
    // Sin el permiso del módulo, ni la plataforma.
    expect(seccionAbierta(avanzado, permisosIa(puede('ninguno'), 'owner'))).toBeFalse();
    // Cuelga de /panel/ia, como todas: el menú principal se ilumina igual.
    expect(avanzado.grupo).toBe('Modelo y claves');
  });
});

const PRIMERA = Symbol('primera');

describe('Inteligencia artificial: guardas de las rutas', () => {
  /** `ruta`: una sección; `null`: la categoría; `PRIMERA`: `/panel/ia` sin sección. */
  let avisos: string[] = [];
  function guarda(rol: Rol, ruta: string | null | typeof PRIMERA, plataforma: 'owner' | 'admin' | 'user' = 'user'): boolean | UrlTree {
    TestBed.resetTestingModule();
    avisos = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SesionService, useValue: sesionFalsa(ROLES[rol], plataforma) },
        { provide: NotificadorService, useValue: { aviso: (m: string) => avisos.push(m) } },
      ],
    });
    const fn = ruta === null ? guardaCategoriaIa : ruta === PRIMERA ? irAPrimeraSeccionIa : guardaSeccionIa(ruta);
    return TestBed.runInInjectionContext(() => fn({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot)) as boolean | UrlTree;
  }

  const url = (r: boolean | UrlTree) => (r instanceof UrlTree ? TestBed.inject(Router).serializeUrl(r) : r);

  it('con ia:gestionar entra a cualquier sección del negocio, y /panel/ia lleva a la primera', () => {
    for (const e of ENTRADAS_IA.filter(x => !x.soloPlataforma)) expect(guarda('ia', e.ruta)).withContext(e.ruta).toBeTrue();
    // «Avanzado (plataforma)»: el negocio va a la primera sección con un aviso que dice por qué; el perfil de la plataforma entra.
    expect(url(guarda('admin', 'avanzado-plataforma'))).toBe('/panel/ia/comportamiento');
    expect(avisos).toEqual([AVISO_SECCION_PLATAFORMA]);
    expect(guarda('admin', 'avanzado-plataforma', 'admin')).toBeTrue();
    expect(guarda('ia', null)).toBeTrue();
    expect(url(guarda('ia', PRIMERA))).toBe('/panel/ia/comportamiento');
  });

  it('sin ia:gestionar, la categoría y cada sección llevan al inicio del panel, como si no existieran', () => {
    expect(url(guarda('ninguno', null))).toBe('/panel');
    expect(url(guarda('ninguno', PRIMERA))).toBe('/panel');
    for (const e of ENTRADAS_IA) expect(url(guarda('ninguno', e.ruta))).withContext(e.ruta).toBe('/panel');
  });

  it('una sección que no existe no se abre', () => {
    expect(url(guarda('ia', 'no-existe'))).toBe('/panel');
  });
});
