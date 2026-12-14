import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type ActivatedRouteSnapshot, type CanActivateFn, Router, type RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import type { CodigoPermiso } from '@bizzgrowth-crm/contratos';
import { routes } from '../../app.routes';
import { SesionService } from '../shared/services/sesion.service';
import { MODULOS_PANEL } from '../shared/utilidades/modulos-panel';
import { inicioGuard } from './permiso.guard';

/**
 * Un permiso por módulo (079, 080): sin el permiso de un módulo, el módulo no
 * existe para la persona. Cada ruta del panel exige el mismo permiso que su
 * entrada del menú, y la entrada al panel lleva a quien tiene un solo módulo
 * directo a él.
 */
describe('Permisos por módulo en las rutas del panel', () => {
  let permisos: CodigoPermiso[] = [];

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p) } }],
    });
  });

  function correr(guardia: CanActivateFn): boolean | string {
    const resultado = runInInjectionContext(TestBed.inject(EnvironmentInjector), () =>
      guardia({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot),
    );
    if (resultado instanceof UrlTree) return TestBed.inject(Router).serializeUrl(resultado);
    return resultado as boolean;
  }

  const hijos = routes.find(ruta => ruta.path === 'panel')?.children ?? [];

  /** Los módulos con pantalla propia en `/panel/<algo>` (la IA lleva su guarda en ia.routes.ts). */
  const conRuta = MODULOS_PANEL.filter(m => m.ruta.startsWith('/panel/') && m.ruta !== '/panel/ia');

  it('cada módulo del menú tiene su ruta con guarda', () => {
    for (const modulo of conRuta) {
      const ruta = hijos.find(h => `/panel/${h.path}` === modulo.ruta);
      expect(ruta).withContext(modulo.ruta).toBeDefined();
      expect(ruta?.canActivate?.length ?? 0).withContext(modulo.ruta).toBeGreaterThan(0);
    }
  });

  it('cada ruta abre con el permiso de su módulo y con ningún otro', () => {
    for (const modulo of conRuta) {
      const guardia = hijos.find(h => `/panel/${h.path}` === modulo.ruta)!.canActivate![0] as CanActivateFn;
      permisos = ['perfil:leer', 'perfil:editar', 'ia:gestionar'];
      expect(correr(guardia)).withContext(`${modulo.ruta} sin ${modulo.permiso}`).toBe('/panel');
      permisos = ['perfil:leer', modulo.permiso];
      expect(correr(guardia)).withContext(`${modulo.ruta} con ${modulo.permiso}`).toBeTrue();
    }
  });

  describe('entrada al panel (el Inicio no es un módulo)', () => {
    it('con dos o más módulos, entra al Inicio', () => {
      permisos = ['perfil:leer', 'lead:leer', 'cliente:leer'];
      expect(correr(inicioGuard)).toBeTrue();
    });

    it('solo con el rol IA, entra directo a Inteligencia artificial', () => {
      permisos = ['perfil:leer', 'perfil:editar', 'ia:gestionar'];
      expect(correr(inicioGuard)).toBe('/panel/ia');
    });

    it('solo con el rol Etiquetas, entra directo a su módulo', () => {
      permisos = ['perfil:leer', 'perfil:editar', 'etiqueta:administrar'];
      expect(correr(inicioGuard)).toBe('/panel/etiquetas');
    });

    it('sin ningún módulo, a su perfil', () => {
      permisos = ['perfil:leer', 'perfil:editar'];
      expect(correr(inicioGuard)).toBe('/panel/ajustes');
    });

    it('la bandeja de Chatwoot no cuenta: vive fuera del panel', () => {
      permisos = ['perfil:leer', 'conversacion:leer'];
      expect(correr(inicioGuard)).toBe('/panel/ajustes');
      permisos = ['perfil:leer', 'conversacion:leer', 'cita:leer'];
      expect(correr(inicioGuard)).toBe('/panel/agenda');
    });
  });
});
