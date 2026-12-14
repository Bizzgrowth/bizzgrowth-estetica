import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { SesionService } from '../shared/services/sesion.service';
import { MODULOS_PANEL } from '../shared/utilidades/modulos-panel';

/**
 * Guard por permiso: si la persona no tiene `permiso`, vuelve a /panel en vez
 * de ver una pantalla que la API respondería con 403 (e2e: el
 * asesor que abría Dirección veía «No pudimos cargar el tablero, revisa la
 * conexión»). Corre después de `authGuard` (ruta padre `panel`), que ya cargó
 * los permisos. El backend sigue exigiendo el permiso en cada ruta.
 */
type Permiso = Parameters<SesionService['puede']>[0];

export const permisoGuard = (permiso: Permiso): CanActivateFn => () => {
  const sesion = inject(SesionService);
  return sesion.puede(permiso) ? true : inject(Router).parseUrl('/panel');
};

/**
 * Entrada al panel (`/panel`, el Inicio). El Inicio no es un módulo: es la
 * portada de la sesión y cada bloque sale del módulo al que pertenece. Quien
 * tiene un solo módulo con pantalla entra directo a él (una persona solo con IA
 * o solo con Etiquetas); quien no tiene ninguno, a su perfil («Mi cuenta»);
 * quien tiene dos o más, al Inicio.
 */
export const inicioGuard: CanActivateFn = () => {
  const sesion = inject(SesionService);
  const suyos = MODULOS_PANEL.filter(modulo => modulo.ruta !== '' && sesion.puede(modulo.permiso));
  if (suyos.length >= 2) return true;
  return inject(Router).parseUrl(suyos[0]?.ruta ?? '/panel/ajustes');
};
