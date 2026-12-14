import { MODULOS, type Modulo } from '@bizzgrowth-crm/contratos';

/** Un módulo del panel: dónde se abre y el único permiso que lo abre. */
export type ModuloPanel = Modulo;

/**
 * Los módulos en el orden del menú, con el permiso que abre cada uno: los de
 * `contratos` (`MODULOS`), los mismos que exigen su entrada del menú
 * (`main-layout.component.ts`), su ruta (`app.routes.ts`) y su API. Un permiso
 * por módulo: sin él, el módulo no existe para la persona. Usuarios lo usa para
 * decir qué módulos da cada rol y cuáles ve cada persona; la entrada al panel,
 * para llevar a cada persona a su módulo.
 */
export const MODULOS_PANEL: readonly ModuloPanel[] = MODULOS;

/** Los módulos que abren estos permisos, en el orden del menú. */
export function modulosDe(permisos: readonly string[]): string[] {
  const tiene = new Set(permisos);
  return MODULOS_PANEL.filter(modulo => tiene.has(modulo.permiso)).map(modulo => modulo.nombre);
}

/**
 * ¿Abre esta persona la pantalla de esa ruta? La ruta pertenece al módulo cuya ruta es su prefijo más largo
 * (`/panel/agenda/ia` es de «Agenda»), y se abre con el permiso de ese módulo, el mismo que exige su guarda. Una ruta que
 * no es de ningún módulo (el Inicio, «Mi cuenta») no se limita aquí. Sirve para no enseñar enlaces a módulos que la
 * persona no tiene: al pulsarlos, la guarda la devolvería sin decir nada.
 */
export function puedeAbrirRuta(permisos: readonly string[], ruta: string): boolean {
  const camino = ruta.split(/[?#]/)[0] ?? '';
  const modulo = MODULOS_PANEL.filter(m => m.ruta && (camino === m.ruta || camino.startsWith(`${m.ruta}/`))).sort(
    (a, b) => b.ruta.length - a.ruta.length,
  )[0];
  return !modulo || permisos.includes(modulo.permiso);
}
