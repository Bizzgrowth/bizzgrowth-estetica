/**
 * los teléfonos inventados de la medición de rendimiento, en un solo sitio: los usan la siembra (`sembrar.ts`) y
 * el Chatwoot falso (`chatwoot-falso.ts`), que tienen que coincidir para que cada conversación caiga en su lead. Son
 * celulares colombianos válidos (+57 310… para leads, +57 320… para clientes) que no son de nadie del negocio: los de
 * la demo del CRM empiezan por +57 390.
 */
export function telefonoLead(n: number): string {
  return `+57310${String(n).padStart(7, '0')}`;
}

export function telefonoCliente(n: number): string {
  return `+57320${String(n).padStart(7, '0')}`;
}
