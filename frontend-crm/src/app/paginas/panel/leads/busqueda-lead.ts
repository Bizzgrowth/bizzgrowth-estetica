import { coincideBusquedaLead, planoBusqueda } from '@bizzgrowth-crm/contratos';

/**
 * La búsqueda de Leads. la regla vive en los contratos (`lista-leads.ts`) porque la lista de
 * Leads se busca en el servidor; aquí quedan los nombres de siempre para la vista por temperatura, que sigue buscando en
 * sus tarjetas cargadas.
 */

/** Minúsculas y sin tildes, para buscar «maria» y encontrar «María». */
export const plano = planoBusqueda;

/** Nombre, notas (lo que escribió el lead) o celular (por dígitos, desde 3). Ver `coincideBusquedaLead`. */
export const coincideBusqueda = coincideBusquedaLead;
