import type { CodigoPermiso } from '@bizzgrowth-crm/contratos';
import { PERMISO_IA } from './vistas-ia';

/**
 * Lo que la persona puede hacer en la categoría «Inteligencia artificial».
 *
 * Desde el módulo se controla con UN solo permiso,
 * `ia:gestionar` (migración 074): quien lo tiene ve y
 * edita todo el módulo (secciones, publicar, probar, qué ve, qué hizo,
 * solicitudes de datos, proveedores y claves); quien no, no lo ve. No hay
 * permisos por sección ni por campo. Lo demás de aquí son permisos de OTROS
 * módulos, para enlazar a donde se edita lo suyo (reglas de la agenda de la IA,
 * servicios y sus precios, asignación) y para los datos de una persona en la ficha.
 *
 * Va aparte de `IaEstado` y sin dependencias de Angular: el menú principal lo
 * usa para decidir si enseña «Inteligencia artificial» sin cargar la
 * categoría, que es perezosa.
 */
export interface PermisosIa {
  /** `ia:gestionar`: todo el módulo. */
  gestionar: boolean;
  /** Horario laboral y festivos se editan en «Reglas de la agenda de la IA». */
  agendaAdministrar: boolean;
  /** Los servicios y sus precios se editan en «Servicios». */
  catalogoAdministrar: boolean;
  /** Qué servicios hace cada profesional se decide en «Asignación y calificación». */
  asignacion: boolean;
  /** Los valores de la ficha del cliente exigen además `lead:leer` o `cliente:leer` (datos de una persona). */
  leadLeer: boolean;
  clienteLeer: boolean;
  /**
   * Perfil de la plataforma (Dirección o Administración), no del equipo del negocio: el único que ve «Avanzado
   * (plataforma)», con los ajustes técnicos de la IA que el negocio no maneja.
   */
  plataforma: boolean;
}

/** Roles de la plataforma (no de un negocio). */
export const ROLES_PLATAFORMA: ReadonlySet<string> = new Set(['owner', 'admin']);

export function esRolPlataforma(rol: string | null | undefined): boolean {
  return ROLES_PLATAFORMA.has(rol ?? '');
}

export function permisosIa(puede: (permiso: CodigoPermiso) => boolean, rol: string | null = null): PermisosIa {
  return {
    gestionar: puede(PERMISO_IA),
    agendaAdministrar: puede('agenda-ia:administrar'),
    catalogoAdministrar: puede('servicio:administrar'),
    asignacion: puede('routing:leer'),
    leadLeer: puede('lead:leer'),
    clienteLeer: puede('cliente:leer'),
    plataforma: esRolPlataforma(rol),
  };
}
